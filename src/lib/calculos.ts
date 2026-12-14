/**
 * Motor de cálculo de la plataforma.
 *
 * REGLA (CLAUDE.md): ningún valor legal, tributario o porcentual se escribe aquí.
 * Todo se lee del bloque `parametros_globales` del JSON del país (argumento `p`).
 * Solo se usan constantes matemáticas universales (12 meses por año, 100 para porcentajes).
 */
import type { MetaPais, ParametrosGlobales } from './tipos';

export type Valores = Record<string, number | boolean | string>;

export interface Paso {
	concepto: string;
	formula?: string;
	valor: string;
}

export interface ResultadoCalculo {
	principal: { etiqueta: string; valor: string };
	resumen: { etiqueta: string; valor: string }[];
	pasos: Paso[];
	notas: string[];
}

const MESES_ANIO = 12;

interface Ctx {
	p: ParametrosGlobales;
	meta: MetaPais;
	m: (n: number) => string; // moneda
	n: (n: number, dec?: number) => string; // número con decimales fijos
	f: (n: number, maxDec?: number) => string; // número sin ceros sobrantes (hasta maxDec decimales)
	pct: (tasa: number) => string; // porcentaje
	uit: number;
}

function crearCtx(p: ParametrosGlobales, meta: MetaPais): Ctx {
	const locale = meta.locale ?? 'es';
	const num = (v: number, dec = 2) =>
		new Intl.NumberFormat(locale, { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: 'always' }).format(
			Number.isFinite(v) ? v : 0,
		);
	return {
		p,
		meta,
		n: num,
		f: (v, maxDec = 4) =>
			new Intl.NumberFormat(locale, { maximumFractionDigits: maxDec, useGrouping: 'always' }).format(Number.isFinite(v) ? v : 0),
		m: (v) => (meta.simbolo_despues ? `${num(v)} ${meta.simbolo_moneda}` : `${meta.simbolo_moneda} ${num(v)}`),
		pct: (t) =>
			`${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(t * 100)}%`,
		uit: Number(p[`uit_${meta.anio_fiscal}`] ?? p.uit ?? 0),
	};
}

const num = (v: Valores[string]) => {
	const x = typeof v === 'number' ? v : parseFloat(String(v));
	return Number.isFinite(x) ? x : 0;
};
const bool = (v: Valores[string]) => v === true || v === 'true';

/** Remuneración computable base: sueldo + asignación familiar (si corresponde). */
function remuneracion(c: Ctx, v: Valores, pasos: Paso[]) {
	const sueldo = num(v.sueldo_bruto);
	const af = bool(v.asignacion_familiar) ? Number(c.p.asignacion_familiar_monto) : 0;
	pasos.push({ concepto: 'Sueldo bruto', valor: c.m(sueldo) });
	if (af > 0) {
		pasos.push({
			concepto: 'Asignación familiar',
			formula: `${c.pct(c.p.asignacion_familiar_porcentaje)} de la RMV (${c.m(c.p[`rmv_${c.meta.anio_fiscal}`] ?? 0)})`,
			valor: c.m(af),
		});
	}
	return { sueldo, af, rc: sueldo + af };
}

/** Impuesto por tramos acumulativos expresados en UIT. */
function impuestoProgresivo(
	c: Ctx,
	base: number,
	tramos: { hasta_uit: number | null; tasa: number }[],
	pasos: Paso[],
) {
	let restante = base;
	let desde = 0;
	let total = 0;
	for (const t of tramos) {
		if (restante <= 0) break;
		const tope = t.hasta_uit === null ? Infinity : t.hasta_uit * c.uit;
		const ancho = tope - desde;
		const gravado = Math.min(restante, ancho);
		const imp = gravado * t.tasa;
		total += imp;
		const rango = t.hasta_uit === null ? `más de ${desde / c.uit} UIT` : `hasta ${t.hasta_uit} UIT`;
		pasos.push({
			concepto: `Tramo ${rango} al ${c.pct(t.tasa)}`,
			formula: `${c.m(gravado)} × ${c.pct(t.tasa)}`,
			valor: c.m(imp),
		});
		restante -= gravado;
		desde = tope;
	}
	return total;
}

function regimen(c: Ctx, id: Valores[string]) {
	const r = c.p.regimenes_laborales?.[String(id)] ?? c.p.regimenes_laborales?.general;
	return r as {
		factor_cts: number;
		factor_gratificacion: number;
		factor_vacaciones: number;
		aplica_essalud: boolean;
		sis_aporte_mensual_empleador: number;
	};
}

function tasaAfpPromedio(c: Ctx) {
	return c.p.afp_aporte_obligatorio + c.p.afp_prima_seguro_aprox + c.p.afp_comision_flujo_promedio;
}

/** CTS, gratificación (con bono) y vacaciones truncas, comunes a cualquier cese. */
function beneficiosTruncos(c: Ctx, v: Valores, rc: number, pasos: Paso[]) {
	const mCts = num(v.meses_cts_trunca);
	const mGrati = num(v.meses_grati_trunca);
	const mVac = num(v.meses_vacaciones_truncas);
	const cts = (rc / MESES_ANIO) * mCts;
	pasos.push({ concepto: 'CTS trunca', formula: `${c.m(rc)} ÷ ${MESES_ANIO} × ${mCts}`, valor: c.m(cts) });
	const grati = (rc / c.p.gratificacion_meses_semestre) * mGrati;
	pasos.push({ concepto: 'Gratificación trunca', formula: `${c.m(rc)} ÷ ${c.p.gratificacion_meses_semestre} × ${mGrati}`, valor: c.m(grati) });
	const bono = grati * c.p.essalud_tasa;
	pasos.push({ concepto: `Bono extraordinario (${c.pct(c.p.essalud_tasa)})`, formula: `${c.m(grati)} × ${c.pct(c.p.essalud_tasa)}`, valor: c.m(bono) });
	const vac = (rc / MESES_ANIO) * mVac;
	pasos.push({ concepto: 'Vacaciones truncas (bruto)', formula: `${c.m(rc)} ÷ ${MESES_ANIO} × ${mVac}`, valor: c.m(vac) });
	const tasa = v.sistema_pension === 'onp' ? c.p.onp_tasa : tasaAfpPromedio(c);
	const desc = vac * tasa;
	pasos.push({
		concepto: `Descuento ${v.sistema_pension === 'onp' ? 'ONP' : 'AFP'} sobre vacaciones (${c.pct(tasa)})`,
		formula: `${c.m(vac)} × ${c.pct(tasa)}`,
		valor: `− ${c.m(desc)}`,
	});
	return { cts, grati, bono, vac, desc, total: cts + grati + bono + vac - desc };
}

type FnCalculo = (c: Ctx, v: Valores) => ResultadoCalculo;

const calculos: Record<string, FnCalculo> = {
	cts(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const { rc: base } = remuneracion(c, v, pasos);
		const grati = num(v.ultima_gratificacion);
		const sexto = grati / c.p.cts_divisor_gratificacion;
		pasos.push({
			concepto: `1/${c.p.cts_divisor_gratificacion} de la última gratificación`,
			formula: `${c.m(grati)} ÷ ${c.p.cts_divisor_gratificacion}`,
			valor: c.m(sexto),
		});
		const rc = base + sexto;
		pasos.push({ concepto: 'Remuneración computable (RC)', valor: c.m(rc) });
		const meses = num(v.meses_computables);
		const dias = num(v.dias_computables);
		const porMeses = (rc / MESES_ANIO) * meses;
		const porDias = (rc / c.p.dias_anio_comercial) * dias;
		pasos.push({ concepto: 'CTS por meses', formula: `${c.m(rc)} ÷ ${MESES_ANIO} × ${meses}`, valor: c.m(porMeses) });
		pasos.push({ concepto: 'CTS por días', formula: `${c.m(rc)} ÷ ${c.p.dias_anio_comercial} × ${dias}`, valor: c.m(porDias) });
		let total = porMeses + porDias;
		const r = regimen(c, v.regimen);
		if (r.factor_cts !== 1) {
			pasos.push({ concepto: 'Ajuste por régimen laboral', formula: `${c.m(total)} × ${c.pct(r.factor_cts)}`, valor: c.m(total * r.factor_cts) });
			total *= r.factor_cts;
		}
		if (meses < 1) {
			notas.push('Para tener derecho a la CTS debes haber laborado al menos un mes completo en el semestre.');
			total = 0;
		}
		return {
			principal: { etiqueta: 'CTS a depositar', valor: c.m(total) },
			resumen: [{ etiqueta: 'Remuneración computable', valor: c.m(rc) }],
			pasos,
			notas,
		};
	},

	gratificacion(c, v) {
		const pasos: Paso[] = [];
		const { rc } = remuneracion(c, v, pasos);
		const meses = num(v.meses_completos);
		const r = regimen(c, v.regimen);
		let base = (rc / c.p.gratificacion_meses_semestre) * meses;
		pasos.push({
			concepto: 'Gratificación base',
			formula: `${c.m(rc)} ÷ ${c.p.gratificacion_meses_semestre} × ${meses}`,
			valor: c.m(base),
		});
		if (r.factor_gratificacion !== 1) {
			pasos.push({ concepto: 'Ajuste por régimen laboral', formula: `${c.m(base)} × ${c.pct(r.factor_gratificacion)}`, valor: c.m(base * r.factor_gratificacion) });
			base *= r.factor_gratificacion;
		}
		const tasa = v.seguro_salud === 'eps_6_75' ? c.p.eps_bono_tasa : c.p.essalud_tasa;
		const bono = base * tasa;
		pasos.push({ concepto: `Bonificación extraordinaria (${c.pct(tasa)})`, formula: `${c.m(base)} × ${c.pct(tasa)}`, valor: c.m(bono) });
		const total = base + bono;
		return {
			principal: { etiqueta: 'Total a recibir', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Gratificación', valor: c.m(base) },
				{ etiqueta: 'Bono extraordinario', valor: c.m(bono) },
			],
			pasos,
			notas: ['La gratificación y el bono extraordinario no tienen descuento de AFP ni ONP.'],
		};
	},

	liquidacion(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const { rc } = remuneracion(c, v, pasos);
		const { cts, grati, bono, vac, desc } = beneficiosTruncos(c, v, rc, pasos);
		let indem = 0;
		if (v.motivo_cese === 'despido_arbitrario') {
			const anios = num(v.anios_servicio);
			const calculada = rc * c.p.indemnizacion_despido_sueldos_por_anio * anios;
			const tope = rc * c.p.indemnizacion_despido_tope_sueldos;
			indem = Math.min(calculada, tope);
			pasos.push({
				concepto: 'Indemnización por despido arbitrario',
				formula: `${c.m(rc)} × ${c.p.indemnizacion_despido_sueldos_por_anio} × ${anios} años (tope ${c.p.indemnizacion_despido_tope_sueldos} sueldos)`,
				valor: c.m(indem),
			});
			if (calculada > tope) notas.push(`La indemnización se limitó al tope de ${c.p.indemnizacion_despido_tope_sueldos} remuneraciones.`);
		} else {
			notas.push('Por renuncia o fin de contrato no corresponde indemnización por despido arbitrario.');
		}
		const total = cts + grati + bono + vac - desc + indem;
		notas.push('El empleador debe pagar la liquidación dentro de las 48 horas siguientes al cese.');
		return {
			principal: { etiqueta: 'Liquidación total estimada', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'CTS trunca', valor: c.m(cts) },
				{ etiqueta: 'Gratificación + bono', valor: c.m(grati + bono) },
				{ etiqueta: 'Vacaciones netas', valor: c.m(vac - desc) },
				...(indem > 0 ? [{ etiqueta: 'Indemnización', valor: c.m(indem) }] : []),
			],
			pasos,
			notas,
		};
	},

	quinta_categoria(c, v) {
		const pasos: Paso[] = [];
		const sueldo = num(v.sueldo_bruto);
		const gratis = num(v.gratificaciones_anuales);
		const otros = num(v.otros_ingresos_anuales);
		const renta = sueldo * (MESES_ANIO + gratis) + otros;
		pasos.push({
			concepto: 'Renta bruta anual',
			formula: `${c.m(sueldo)} × (${MESES_ANIO} + ${gratis}) + ${c.m(otros)}`,
			valor: c.m(renta),
		});
		const ded = c.p.deduccion_fija_uit_trabajo * c.uit;
		pasos.push({ concepto: `Deducción de ${c.p.deduccion_fija_uit_trabajo} UIT`, formula: `${c.p.deduccion_fija_uit_trabajo} × ${c.m(c.uit)}`, valor: `− ${c.m(ded)}` });
		const neta = Math.max(0, renta - ded);
		pasos.push({ concepto: 'Renta neta imponible', valor: c.m(neta) });
		const imp = impuestoProgresivo(c, neta, c.p.tramos_impuesto_renta_trabajo, pasos);
		const mensual = imp / MESES_ANIO;
		pasos.push({ concepto: 'Retención mensual', formula: `${c.m(imp)} ÷ ${MESES_ANIO}`, valor: c.m(mensual) });
		return {
			principal: { etiqueta: 'Retención mensual de 5ta', valor: c.m(mensual) },
			resumen: [
				{ etiqueta: 'Impuesto anual', valor: c.m(imp) },
				{ etiqueta: 'Renta neta imponible', valor: c.m(neta) },
			],
			pasos,
			notas: [
				`Además de las ${c.p.deduccion_fija_uit_trabajo} UIT puedes deducir hasta ${c.p.deduccion_adicional_max_uit_trabajo} UIT adicionales por gastos sustentados (no incluidos en este cálculo).`,
			],
		};
	},

	quinta_mes_a_mes(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const sueldo = num(v.sueldo_bruto);
		const calendario = c.p.quinta_retencion_calendario as { mes: string; divisor: number; restar_retenciones_hasta: number }[];
		const inicio = Math.max(0, calendario.findIndex((m) => m.mes === v.mes_inicio));
		const mesesTrabajados = calendario.length - inicio;
		// Gratificaciones: proporcionales a los meses trabajados en cada semestre.
		const semestre = c.p.gratificacion_meses_semestre;
		const conGratis = bool(v.incluye_gratificaciones);
		const mesesSem1 = Math.max(0, semestre - inicio);
		const mesesSem2 = Math.min(semestre, mesesTrabajados);
		const gratis = conGratis ? (sueldo / semestre) * (mesesSem1 + mesesSem2) : 0;
		const otros = num(v.otros_ingresos_anuales);
		const renta = sueldo * mesesTrabajados + gratis + otros;
		pasos.push({
			concepto: 'Proyección de renta bruta anual',
			formula: `${c.m(sueldo)} × ${mesesTrabajados} meses + ${c.m(gratis)} gratificaciones + ${c.m(otros)} otros`,
			valor: c.m(renta),
		});
		pasos.push({ concepto: 'Proyección expresada en UIT', formula: `${c.m(renta)} ÷ ${c.m(c.uit)}`, valor: `${c.n(renta / c.uit)} UIT` });
		const ded = c.p.deduccion_fija_uit_trabajo * c.uit;
		const neta = Math.max(0, renta - ded);
		pasos.push({ concepto: `Renta neta (menos ${c.p.deduccion_fija_uit_trabajo} UIT = ${c.m(ded)})`, formula: `${c.m(renta)} − ${c.m(ded)}`, valor: c.m(neta) });
		const anual = impuestoProgresivo(c, neta, c.p.tramos_impuesto_renta_trabajo, pasos);
		pasos.push({ concepto: 'Impuesto anual proyectado', valor: c.m(anual) });
		// Procedimiento del artículo 40 del Reglamento: divisores 12, 9, 8, 5, 4 y ajuste en diciembre.
		const retenciones: number[] = [];
		calendario.forEach((m, i) => {
			if (i < inicio) return void retenciones.push(0);
			const previas = retenciones.slice(0, m.restar_retenciones_hasta).reduce((s, r) => s + r, 0);
			const ret = Math.max(0, (anual - previas) / m.divisor);
			retenciones.push(ret);
			pasos.push({
				concepto: `Retención de ${c.p.quinta_nombres_meses[m.mes]}`,
				formula: previas > 0 ? `(${c.m(anual)} − ${c.m(previas)} ya retenidos) ÷ ${m.divisor}` : `${c.m(anual)} ÷ ${m.divisor}`,
				valor: c.m(ret),
			});
		});
		const primera = retenciones[inicio];
		notas.push('Retención estimada con una remuneración constante. Si tu sueldo cambia o recibes bonos, tu empleador recalcula la proyección cada mes y la retención varía.');
		notas.push('La bonificación extraordinaria del 9 % y las deducciones adicionales de hasta 3 UIT no se incluyen en la proyección.');
		return {
			principal: { etiqueta: `Retención de ${c.p.quinta_nombres_meses[calendario[inicio].mes]}`, valor: c.m(primera) },
			resumen: [
				{ etiqueta: 'Impuesto anual', valor: c.m(anual) },
				{ etiqueta: 'Proyección anual', valor: `${c.n(renta / c.uit)} UIT` },
				{ etiqueta: 'Renta neta', valor: c.m(neta) },
			],
			pasos,
			notas,
		};
	},

	renuncia_vs_despido(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const { rc } = remuneracion(c, v, pasos);
		const comunes = beneficiosTruncos(c, v, rc, pasos);
		pasos.push({ concepto: 'Total si renuncias (beneficios truncos)', valor: c.m(comunes.total) });
		const anios = num(v.anios_servicio);
		const meses = num(v.meses_adicionales);
		const porAnio = c.p.indemnizacion_despido_sueldos_por_anio;
		const calculada = rc * porAnio * anios + ((rc * porAnio) / MESES_ANIO) * meses;
		const tope = rc * c.p.indemnizacion_despido_tope_sueldos;
		const indem = Math.min(calculada, tope);
		pasos.push({
			concepto: 'Indemnización por despido arbitrario',
			formula: `${c.m(rc)} × ${porAnio} × ${c.f(anios)} años + dozavos por ${c.f(meses)} meses (tope ${c.p.indemnizacion_despido_tope_sueldos} sueldos = ${c.m(tope)})`,
			valor: c.m(indem),
		});
		if (calculada > tope) notas.push(`La indemnización se limitó al tope de ${c.p.indemnizacion_despido_tope_sueldos} remuneraciones.`);
		const despido = comunes.total + indem;
		pasos.push({ concepto: 'Total si te despiden sin causa justa', formula: `${c.m(comunes.total)} + ${c.m(indem)}`, valor: c.m(despido) });
		notas.push('En ambos casos cobras la CTS, la gratificación y las vacaciones truncas; la diferencia es la indemnización, que solo corresponde en contratos a plazo indeterminado tras el periodo de prueba.');
		notas.push('Si renuncias debes avisar con 30 días de anticipación (salvo que el empleador te exonere).');
		return {
			principal: { etiqueta: 'Diferencia a favor del despido arbitrario', valor: c.m(indem) },
			resumen: [
				{ etiqueta: 'Si renuncias', valor: c.m(comunes.total) },
				{ etiqueta: 'Si te despiden', valor: c.m(despido) },
			],
			pasos,
			notas,
		};
	},

	recibo_honorarios(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const monto = num(v.monto);
		const susp = bool(v.suspension_cuarta);
		const limite = c.p.limite_emision_rxh_sin_retencion;
		const tasa = c.p.retencion_cuarta_categoria_tasa;
		let bruto: number;
		let neto: number;
		if (v.modo === 'neto_a_bruto') {
			neto = monto;
			pasos.push({ concepto: 'Monto neto que deseas cobrar', valor: c.m(neto) });
			if (susp || neto <= limite) {
				bruto = neto;
				pasos.push({ concepto: 'Monto bruto a emitir', formula: 'No aplica retención: bruto = neto', valor: c.m(bruto) });
			} else {
				bruto = neto / (1 - tasa);
				pasos.push({ concepto: 'Monto bruto a emitir', formula: `${c.m(neto)} ÷ (1 − ${c.pct(tasa)})`, valor: c.m(bruto) });
			}
		} else {
			bruto = monto;
			const aplica = !susp && bruto > limite;
			neto = aplica ? bruto * (1 - tasa) : bruto;
			pasos.push({ concepto: 'Monto bruto del recibo', valor: c.m(bruto) });
		}
		const ret = bruto - neto;
		pasos.push({
			concepto: `Retención de 4ta categoría (${c.pct(tasa)})`,
			formula: ret > 0 ? `${c.m(bruto)} × ${c.pct(tasa)}` : susp ? 'Con suspensión de retenciones' : `Recibo no supera ${c.m(limite)}`,
			valor: `− ${c.m(ret)}`,
		});
		pasos.push({ concepto: 'Monto neto a cobrar', valor: c.m(neto) });
		if (ret === 0) notas.push(susp ? 'Con constancia de suspensión vigente no te retienen el impuesto.' : `Los recibos de hasta ${c.m(limite)} no tienen retención.`);
		return {
			principal: v.modo === 'neto_a_bruto'
				? { etiqueta: 'Debes emitir el recibo por', valor: c.m(bruto) }
				: { etiqueta: 'Monto neto a cobrar', valor: c.m(neto) },
			resumen: [
				{ etiqueta: 'Bruto', valor: c.m(bruto) },
				{ etiqueta: 'Retención', valor: c.m(ret) },
				{ etiqueta: 'Neto', valor: c.m(neto) },
			],
			pasos,
			notas,
		};
	},

	sueldo_neto(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const { rc } = remuneracion(c, v, pasos);
		pasos.push({ concepto: 'Remuneración bruta total', valor: c.m(rc) });
		let pension = 0;
		const sistema = String(v.sistema_pension);
		if (sistema.startsWith('onp')) {
			pension = rc * c.p.onp_tasa;
			pasos.push({ concepto: `ONP (${c.pct(c.p.onp_tasa)})`, formula: `${c.m(rc)} × ${c.pct(c.p.onp_tasa)}`, valor: `− ${c.m(pension)}` });
		} else {
			const afp = c.p.afp_comisiones?.[sistema];
			const comision = v.tipo_comision_afp === 'flujo' ? afp.comision_flujo : afp.comision_mixta_flujo;
			const aporte = rc * c.p.afp_aporte_obligatorio;
			const prima = rc * c.p.afp_prima_seguro_aprox;
			const com = rc * comision;
			pasos.push({ concepto: `${afp.nombre}: aporte obligatorio (${c.pct(c.p.afp_aporte_obligatorio)})`, formula: `${c.m(rc)} × ${c.pct(c.p.afp_aporte_obligatorio)}`, valor: `− ${c.m(aporte)}` });
			pasos.push({ concepto: `Prima de seguro (${c.pct(c.p.afp_prima_seguro_aprox)})`, formula: `${c.m(rc)} × ${c.pct(c.p.afp_prima_seguro_aprox)}`, valor: `− ${c.m(prima)}` });
			pasos.push({ concepto: `Comisión ${v.tipo_comision_afp === 'flujo' ? 'sobre el flujo' : 'mixta (parte sobre sueldo)'} (${c.pct(comision)})`, formula: `${c.m(rc)} × ${c.pct(comision)}`, valor: `− ${c.m(com)}` });
			pension = aporte + prima + com;
			if (v.tipo_comision_afp !== 'flujo') notas.push('En la comisión mixta la AFP cobra además un porcentaje anual sobre tu fondo acumulado, que no se descuenta del sueldo.');
		}
		const sueldosAnio = MESES_ANIO + c.p.gratificaciones_por_anio;
		const renta = rc * sueldosAnio;
		const neta = Math.max(0, renta - c.p.deduccion_fija_uit_trabajo * c.uit);
		const pasosImp: Paso[] = [];
		const impAnual = impuestoProgresivo(c, neta, c.p.tramos_impuesto_renta_trabajo, pasosImp);
		const quinta = impAnual / MESES_ANIO;
		pasos.push({
			concepto: 'Retención de 5ta categoría',
			formula: `Renta anual ${c.m(renta)} (${sueldosAnio} sueldos) − ${c.p.deduccion_fija_uit_trabajo} UIT = ${c.m(neta)} → impuesto ${c.m(impAnual)} ÷ ${MESES_ANIO}`,
			valor: `− ${c.m(quinta)}`,
		});
		const neto = rc - pension - quinta;
		pasos.push({ concepto: 'Sueldo neto mensual', valor: c.m(neto) });
		return {
			principal: { etiqueta: 'Sueldo neto mensual', valor: c.m(neto) },
			resumen: [
				{ etiqueta: 'Descuento pensión', valor: c.m(pension) },
				{ etiqueta: 'Impuesto 5ta', valor: c.m(quinta) },
			],
			pasos,
			notas,
		};
	},

	horas_extras(c, v) {
		const pasos: Paso[] = [];
		const sueldo = num(v.sueldo_bruto);
		let hora = sueldo / c.p.dias_mes_remuneracion / c.p.horas_jornada_diaria;
		pasos.push({
			concepto: 'Valor hora ordinaria',
			formula: `${c.m(sueldo)} ÷ ${c.p.dias_mes_remuneracion} ÷ ${c.p.horas_jornada_diaria}`,
			valor: c.m(hora),
		});
		if (bool(v.horario_nocturno)) {
			const r = c.p.trabajo_nocturno_recargo;
			pasos.push({ concepto: `Recargo nocturno (${c.pct(r)})`, formula: `${c.m(hora)} × (1 + ${c.pct(r)})`, valor: c.m(hora * (1 + r)) });
			hora *= 1 + r;
		}
		const r25 = c.p.recargo_horas_extras_2_primeras;
		const r35 = c.p.recargo_horas_extras_siguientes;
		const h25 = num(v.horas_25);
		const h35 = num(v.horas_35);
		const v25 = hora * (1 + r25);
		const v35 = hora * (1 + r35);
		pasos.push({ concepto: `Horas al ${c.pct(r25)}`, formula: `${h25} h × ${c.m(v25)}`, valor: c.m(h25 * v25) });
		pasos.push({ concepto: `Horas al ${c.pct(r35)}`, formula: `${h35} h × ${c.m(v35)}`, valor: c.m(h35 * v35) });
		const total = h25 * v25 + h35 * v35;
		return {
			principal: { etiqueta: 'Pago por horas extras', valor: c.m(total) },
			resumen: [
				{ etiqueta: `Hora extra ${c.pct(r25)}`, valor: c.m(v25) },
				{ etiqueta: `Hora extra ${c.pct(r35)}`, valor: c.m(v35) },
			],
			pasos,
			notas: [],
		};
	},

	vacaciones(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const { rc } = remuneracion(c, v, pasos);
		const meses = num(v.meses_trabajados);
		const dias = num(v.dias_trabajados);
		const porMeses = (rc / MESES_ANIO) * meses;
		const porDias = (rc / c.p.dias_anio_comercial) * dias;
		pasos.push({ concepto: 'Vacaciones truncas por meses', formula: `${c.m(rc)} ÷ ${MESES_ANIO} × ${meses}`, valor: c.m(porMeses) });
		pasos.push({ concepto: 'Vacaciones truncas por días', formula: `${c.m(rc)} ÷ ${c.p.dias_anio_comercial} × ${dias}`, valor: c.m(porDias) });
		const truncas = porMeses + porDias;
		const periodos = num(v.periodos_vencidos);
		const remVencidas = rc * periodos * c.p.vacaciones_vencidas_remuneraciones_por_periodo;
		const indem = rc * periodos * c.p.vacaciones_vencidas_indemnizacion_por_periodo;
		if (periodos > 0) {
			pasos.push({ concepto: 'Remuneración vacacional vencida', formula: `${c.m(rc)} × ${periodos} periodo(s)`, valor: c.m(remVencidas) });
			pasos.push({ concepto: 'Indemnización vacacional (no afecta a pensión)', formula: `${c.m(rc)} × ${periodos} periodo(s)`, valor: c.m(indem) });
			notas.push('La triple remuneración vacacional incluye además el sueldo ya pagado por el trabajo realizado.');
		}
		const afecto = truncas + remVencidas;
		const esOnp = String(v.sistema_pension).startsWith('onp');
		const tasa = esOnp ? c.p.onp_tasa : tasaAfpPromedio(c);
		const desc = afecto * tasa;
		pasos.push({ concepto: `Descuento ${esOnp ? 'ONP' : 'AFP'} (${c.pct(tasa)})`, formula: `${c.m(afecto)} × ${c.pct(tasa)}`, valor: `− ${c.m(desc)}` });
		const neto = afecto - desc + indem;
		pasos.push({ concepto: 'Neto a recibir', valor: c.m(neto) });
		return {
			principal: { etiqueta: 'Neto a recibir', valor: c.m(neto) },
			resumen: [
				{ etiqueta: 'Bruto afecto', valor: c.m(afecto) },
				{ etiqueta: 'Descuento pensión', valor: c.m(desc) },
				...(indem > 0 ? [{ etiqueta: 'Indemnización', valor: c.m(indem) }] : []),
			],
			pasos,
			notas,
		};
	},

	igv(c, v) {
		const pasos: Paso[] = [];
		const monto = num(v.monto);
		const tasa = v.tasa_igv === 'tasa_reducida_mype' ? c.p.igv_tasa_reducida_mype : c.p.igv_tasa;
		let base: number;
		let igv: number;
		let total: number;
		if (v.operacion === 'sumar_igv') {
			base = monto;
			igv = base * tasa;
			total = base + igv;
			pasos.push({ concepto: 'Valor de venta (base imponible)', valor: c.m(base) });
			pasos.push({ concepto: `IGV (${c.pct(tasa)})`, formula: `${c.m(base)} × ${c.pct(tasa)}`, valor: c.m(igv) });
			pasos.push({ concepto: 'Precio de venta con IGV', formula: `${c.m(base)} + ${c.m(igv)}`, valor: c.m(total) });
		} else {
			total = monto;
			base = total / (1 + tasa);
			igv = total - base;
			pasos.push({ concepto: 'Precio de venta con IGV', valor: c.m(total) });
			pasos.push({ concepto: 'Base imponible', formula: `${c.m(total)} ÷ (1 + ${c.pct(tasa)})`, valor: c.m(base) });
			pasos.push({ concepto: `IGV (${c.pct(tasa)})`, formula: `${c.m(total)} − ${c.m(base)}`, valor: c.m(igv) });
		}
		return {
			principal:
				v.operacion === 'sumar_igv'
					? { etiqueta: 'Precio con IGV', valor: c.m(total) }
					: { etiqueta: 'IGV incluido', valor: c.m(igv) },
			resumen: [
				{ etiqueta: 'Base imponible', valor: c.m(base) },
				{ etiqueta: `IGV ${c.pct(tasa)}`, valor: c.m(igv) },
				{ etiqueta: 'Total', valor: c.m(total) },
			],
			pasos,
			notas: [],
		};
	},

	nuevo_rus(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const ingresos = num(v.ingresos_mes);
		const compras = num(v.compras_mes);
		const mayor = Math.max(ingresos, compras);
		pasos.push({ concepto: 'Ingresos brutos del mes', valor: c.m(ingresos) });
		pasos.push({ concepto: 'Compras del mes', valor: c.m(compras) });
		pasos.push({ concepto: 'Monto que define la categoría (el mayor)', valor: c.m(mayor) });
		const cats = [...c.p.nuevo_rus_categorias].sort((a: any, b: any) => a.tope_ingresos_compras - b.tope_ingresos_compras);
		const cat = cats.find((k: any) => mayor <= k.tope_ingresos_compras);
		for (const k of cats) {
			pasos.push({ concepto: `Categoría ${k.categoria}: hasta ${c.m(k.tope_ingresos_compras)}`, formula: `Cuota mensual`, valor: c.m(k.cuota_mensual) });
		}
		if (!cat) {
			const tope = cats[cats.length - 1].tope_ingresos_compras;
			notas.push(`Tus ingresos o compras superan ${c.m(tope)}: no puedes permanecer en el Nuevo RUS. Evalúa el RER o el Régimen MYPE Tributario.`);
			return {
				principal: { etiqueta: 'Resultado', valor: 'Excede el Nuevo RUS' },
				resumen: [],
				pasos,
				notas,
			};
		}
		return {
			principal: { etiqueta: `Categoría ${cat.categoria} — cuota mensual`, valor: c.m(cat.cuota_mensual) },
			resumen: [{ etiqueta: 'Categoría', valor: String(cat.categoria) }],
			pasos,
			notas,
		};
	},

	rmt(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const ingresos = num(v.ingresos_anuales);
		const utilidad = num(v.utilidad_anual);
		const pc = c.p.rmt_pago_a_cuenta;
		const limitePc = pc.limite_ingresos_uit * c.uit;
		const tasaPc = ingresos <= limitePc ? pc.tasa_hasta_limite : pc.tasa_sobre_limite;
		const pagoMensual = (ingresos / MESES_ANIO) * tasaPc;
		pasos.push({
			concepto: `Tasa de pago a cuenta (${ingresos <= limitePc ? 'hasta' : 'más de'} ${pc.limite_ingresos_uit} UIT = ${c.m(limitePc)})`,
			valor: c.pct(tasaPc),
		});
		pasos.push({ concepto: 'Pago a cuenta mensual', formula: `${c.m(ingresos)} ÷ ${MESES_ANIO} × ${c.pct(tasaPc)}`, valor: c.m(pagoMensual) });
		pasos.push({ concepto: 'Utilidad neta tributaria', valor: c.m(utilidad) });
		const imp = impuestoProgresivo(c, utilidad, c.p.regimen_mype_tributario_tramos_anuales, pasos);
		const pagosAnuales = pagoMensual * MESES_ANIO;
		const saldo = imp - pagosAnuales;
		pasos.push({ concepto: 'Impuesto a la Renta anual', valor: c.m(imp) });
		pasos.push({
			concepto: saldo >= 0 ? 'Saldo a regularizar en la declaración anual' : 'Saldo a favor',
			formula: `${c.m(imp)} − ${c.m(pagosAnuales)} (pagos a cuenta)`,
			valor: c.m(Math.abs(saldo)),
		});
		const limiteRegimen = c.p.rmt_limite_ingresos_anuales_uit * c.uit;
		if (ingresos > limiteRegimen) {
			notas.push(`Tus ingresos superan ${c.p.rmt_limite_ingresos_anuales_uit} UIT (${c.m(limiteRegimen)}): no puedes permanecer en el Régimen MYPE Tributario.`);
		}
		return {
			principal: { etiqueta: 'Impuesto a la Renta anual', valor: c.m(imp) },
			resumen: [
				{ etiqueta: 'Pago a cuenta mensual', valor: c.m(pagoMensual) },
				{ etiqueta: saldo >= 0 ? 'Saldo a regularizar' : 'Saldo a favor', valor: c.m(Math.abs(saldo)) },
			],
			pasos,
			notas,
		};
	},

	multa_electoral(c, v) {
		const pasos: Paso[] = [];
		const tasas = c.p.multa_electoral_porcentaje_uit;
		const clasif = String(v.clasificacion_distrito);
		const tasaVoto = tasas[clasif] ?? 0;
		const multaVoto = bool(v.no_voto) ? c.uit * tasaVoto : 0;
		const multaMesa = bool(v.miembro_mesa_omiso) ? c.uit * tasas.miembro_mesa_omiso : 0;
		pasos.push({ concepto: 'Valor de la UIT', valor: c.m(c.uit) });
		pasos.push({
			concepto: 'Multa por no votar',
			formula: bool(v.no_voto) ? `${c.pct(tasaVoto)} × ${c.m(c.uit)}` : 'Sí votaste',
			valor: c.m(multaVoto),
		});
		pasos.push({
			concepto: 'Multa por no asistir como miembro de mesa',
			formula: bool(v.miembro_mesa_omiso) ? `${c.pct(tasas.miembro_mesa_omiso)} × ${c.m(c.uit)}` : 'No aplica',
			valor: c.m(multaMesa),
		});
		return {
			principal: { etiqueta: 'Multa total', valor: c.m(multaVoto + multaMesa) },
			resumen: [
				{ etiqueta: 'Por no votar', valor: c.m(multaVoto) },
				{ etiqueta: 'Miembro de mesa', valor: c.m(multaMesa) },
			],
			pasos,
			notas: [],
		};
	},

	uit_soles(c, v) {
		const cantidad = num(v.cantidad);
		const pasos: Paso[] = [{ concepto: `Valor de la UIT ${c.meta.anio_fiscal}`, valor: c.m(c.uit) }];
		if (v.direccion === 'soles_a_uit') {
			const uits = c.uit ? cantidad / c.uit : 0;
			pasos.push({ concepto: 'Equivalente en UIT', formula: `${c.m(cantidad)} ÷ ${c.m(c.uit)}`, valor: `${c.n(uits, 4)} UIT` });
			return { principal: { etiqueta: 'Equivalente', valor: `${c.n(uits, 4)} UIT` }, resumen: [], pasos, notas: [] };
		}
		const soles = cantidad * c.uit;
		pasos.push({ concepto: 'Equivalente en soles', formula: `${c.n(cantidad, 2)} × ${c.m(c.uit)}`, valor: c.m(soles) });
		return { principal: { etiqueta: 'Equivalente', valor: c.m(soles) }, resumen: [], pasos, notas: [] };
	},

	costo_empleador(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const { rc, sueldo } = remuneracion(c, v, pasos);
		const r = regimen(c, v.regimen_empresa);
		const essalud = r.aplica_essalud ? rc * c.p.essalud_tasa : 0;
		if (r.aplica_essalud) {
			pasos.push({ concepto: `EsSalud (${c.pct(c.p.essalud_tasa)})`, formula: `${c.m(rc)} × ${c.pct(c.p.essalud_tasa)}`, valor: c.m(essalud) });
		}
		const sis = r.sis_aporte_mensual_empleador;
		if (sis > 0) {
			pasos.push({ concepto: 'Aporte SIS del empleador', valor: c.m(sis) });
			notas.push('En microempresa el trabajador se afilia al SIS semicontributivo; el aporte del empleador es aproximado.');
		}
		const gratiAnual = rc * c.p.gratificaciones_por_anio * r.factor_gratificacion;
		const gratiMes = (gratiAnual / MESES_ANIO) * (1 + c.p.essalud_tasa);
		const ctsMes = ((rc + (rc * r.factor_gratificacion) / c.p.cts_divisor_gratificacion) / MESES_ANIO) * r.factor_cts;
		const vacMes = (rc / MESES_ANIO) * r.factor_vacaciones;
		pasos.push({
			concepto: 'Provisión mensual de CTS',
			formula: `(${c.m(rc)} + 1/${c.p.cts_divisor_gratificacion} gratificación) ÷ ${MESES_ANIO} × ${c.pct(r.factor_cts)}`,
			valor: c.m(ctsMes),
		});
		pasos.push({
			concepto: 'Provisión mensual de gratificaciones + bono',
			formula: `${c.m(rc)} × ${c.p.gratificaciones_por_anio} × ${c.pct(r.factor_gratificacion)} ÷ ${MESES_ANIO} × (1 + ${c.pct(c.p.essalud_tasa)})`,
			valor: c.m(gratiMes),
		});
		pasos.push({
			concepto: 'Provisión mensual de vacaciones',
			formula: `${c.m(rc)} ÷ ${MESES_ANIO} × ${c.pct(r.factor_vacaciones)}`,
			valor: c.m(vacMes),
		});
		const total = rc + essalud + sis + ctsMes + gratiMes + vacMes;
		const sobrecosto = rc > 0 ? (total - rc) / rc : 0;
		pasos.push({ concepto: 'Costo mensual total', valor: c.m(total) });
		return {
			principal: { etiqueta: 'Costo mensual real para la empresa', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Sueldo ofrecido', valor: c.m(sueldo) },
				{ etiqueta: 'Sobrecosto laboral', valor: c.pct(sobrecosto) },
				{ etiqueta: 'Costo anual', valor: c.m(total * MESES_ANIO) },
			],
			pasos,
			notas,
		};
	},

	descanso_medico(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const sueldo = num(v.sueldo_bruto);
		const dias = num(v.dias_descanso_acumulados);
		const diario = sueldo / c.p.dias_mes_remuneracion;
		const limiteEmp = c.p.descanso_medico_dias_cargo_empleador;
		const diasEmp = Math.min(dias, limiteEmp);
		const diasEss = Math.max(0, Math.min(dias, c.p.subsidio_incapacidad_max_dias) - limiteEmp);
		pasos.push({ concepto: 'Remuneración diaria', formula: `${c.m(sueldo)} ÷ ${c.p.dias_mes_remuneracion}`, valor: c.m(diario) });
		pasos.push({ concepto: `Días a cargo del empleador (primeros ${limiteEmp})`, formula: `${diasEmp} días × ${c.m(diario)}`, valor: c.m(diasEmp * diario) });
		pasos.push({ concepto: 'Días subsidiados por EsSalud', formula: `${diasEss} días × ${c.m(diario)}`, valor: c.m(diasEss * diario) });
		if (dias > c.p.subsidio_incapacidad_max_dias) {
			notas.push(`El subsidio por incapacidad temporal tiene un máximo de ${c.p.subsidio_incapacidad_max_dias} días.`);
		}
		const total = (diasEmp + diasEss) * diario;
		return {
			principal: { etiqueta: 'Total por descanso médico', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Paga el empleador', valor: c.m(diasEmp * diario) },
				{ etiqueta: 'Subsidia EsSalud', valor: c.m(diasEss * diario) },
			],
			pasos,
			notas,
		};
	},

	// ───────────── Calculadoras financieras y matemáticas universales ─────────────

	interes_compuesto(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const capital = num(v.capital_inicial);
		const aporte = num(v.aporte_mensual);
		const r = num(v.tasa_anual) / 100;
		const anios = num(v.anios);
		const frecuencia = String(v.frecuencia);
		const n = Number(c.p.frecuencias_capitalizacion?.[frecuencia] ?? MESES_ANIO);
		const meses = anios * MESES_ANIO;
		// Tasa mensual equivalente: los aportes se hacen cada mes aunque la capitalización tenga otra frecuencia.
		const iMes = Math.pow(1 + r / n, n / MESES_ANIO) - 1;
		const tea = Math.pow(1 + r / n, n) - 1;
		pasos.push({ concepto: 'Capitalizaciones por año', valor: c.n(n, 0) });
		pasos.push({ concepto: 'Tasa efectiva anual (TEA)', formula: `(1 + ${c.pct(r)} ÷ ${n})^${n} − 1`, valor: c.pct(tea) });
		pasos.push({ concepto: 'Tasa mensual equivalente', formula: `(1 + ${c.pct(r)} ÷ ${n})^(${n} ÷ ${MESES_ANIO}) − 1`, valor: c.pct(iMes) });
		const factor = Math.pow(1 + iMes, meses);
		const fvCapital = capital * factor;
		const fvAportes = iMes === 0 ? aporte * meses : aporte * ((factor - 1) / iMes);
		pasos.push({ concepto: 'Capital inicial al final del plazo', formula: `${c.m(capital)} × (1 + i)^${c.n(meses, 0)}`, valor: c.m(fvCapital) });
		pasos.push({
			concepto: 'Aportes mensuales al final del plazo',
			formula: `${c.m(aporte)} × [(1 + i)^${c.n(meses, 0)} − 1] ÷ i`,
			valor: c.m(fvAportes),
		});
		const total = fvCapital + fvAportes;
		const aportado = capital + aporte * meses;
		const intereses = total - aportado;
		pasos.push({ concepto: 'Total aportado', formula: `${c.m(capital)} + ${c.m(aporte)} × ${c.n(meses, 0)} meses`, valor: c.m(aportado) });
		pasos.push({ concepto: 'Intereses generados', formula: `${c.m(total)} − ${c.m(aportado)}`, valor: c.m(intereses) });
		notas.push('Se asume que los aportes se realizan al final de cada mes y que la tasa se mantiene constante.');
		return {
			principal: { etiqueta: 'Monto final', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Total aportado', valor: c.m(aportado) },
				{ etiqueta: 'Intereses generados', valor: c.m(intereses) },
			],
			pasos,
			notas,
		};
	},

	cuota_prestamo(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const monto = num(v.monto_prestamo);
		const r = num(v.tasa_anual) / 100;
		const plazo = num(v.plazo);
		const n = Math.round(v.unidad_plazo === 'meses' ? plazo : plazo * MESES_ANIO);
		const i = r / MESES_ANIO;
		pasos.push({ concepto: 'Número de cuotas mensuales', formula: v.unidad_plazo === 'meses' ? `${plazo} meses` : `${plazo} años × ${MESES_ANIO}`, valor: c.n(n, 0) });
		pasos.push({ concepto: 'Tasa de interés mensual', formula: `${c.pct(r)} ÷ ${MESES_ANIO}`, valor: c.pct(i) });
		if (n <= 0) {
			notas.push('Ingresa un plazo mayor que cero.');
			return { principal: { etiqueta: 'Cuota mensual', valor: c.m(0) }, resumen: [], pasos, notas };
		}
		const cuota = i === 0 ? monto / n : (monto * i) / (1 - Math.pow(1 + i, -n));
		pasos.push({
			concepto: 'Cuota mensual fija (sistema francés)',
			formula: i === 0 ? `${c.m(monto)} ÷ ${n}` : `${c.m(monto)} × i ÷ [1 − (1 + i)^−${n}]`,
			valor: c.m(cuota),
		});
		const interes1 = monto * i;
		pasos.push({ concepto: 'Primera cuota: parte de intereses', formula: `${c.m(monto)} × ${c.pct(i)}`, valor: c.m(interes1) });
		pasos.push({ concepto: 'Primera cuota: amortización de capital', formula: `${c.m(cuota)} − ${c.m(interes1)}`, valor: c.m(cuota - interes1) });
		const total = cuota * n;
		const intereses = total - monto;
		pasos.push({ concepto: 'Total a pagar', formula: `${c.m(cuota)} × ${n}`, valor: c.m(total) });
		pasos.push({ concepto: 'Total de intereses', formula: `${c.m(total)} − ${c.m(monto)}`, valor: c.m(intereses) });
		notas.push('No incluye seguros, comisiones ni impuestos, que pueden elevar el costo real del préstamo.');
		return {
			principal: { etiqueta: 'Cuota mensual', valor: c.m(cuota) },
			resumen: [
				{ etiqueta: 'Total a pagar', valor: c.m(total) },
				{ etiqueta: 'Total de intereses', valor: c.m(intereses) },
			],
			pasos,
			notas,
		};
	},

	porcentajes(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const x = num(v.valor_x);
		const y = num(v.valor_y);
		if (v.modo === 'que_porcentaje') {
			if (y === 0) {
				notas.push('Y no puede ser cero: no se puede dividir entre cero.');
				return { principal: { etiqueta: `${c.f(x)} es de ${c.f(y)}`, valor: '—' }, resumen: [], pasos, notas };
			}
			const p = x / y;
			pasos.push({ concepto: 'División', formula: `${c.f(x)} ÷ ${c.f(y)}`, valor: c.f(p, 4) });
			pasos.push({ concepto: 'Convertir a porcentaje', formula: `${c.f(p, 4)} × 100`, valor: c.pct(p) });
			return { principal: { etiqueta: `${c.f(x)} es de ${c.f(y)}`, valor: c.pct(p) }, resumen: [], pasos, notas };
		}
		if (v.modo === 'variacion') {
			if (x === 0) {
				notas.push('El valor inicial (X) no puede ser cero para calcular una variación porcentual.');
				return { principal: { etiqueta: 'Variación porcentual', valor: '—' }, resumen: [], pasos, notas };
			}
			const dif = y - x;
			const p = dif / Math.abs(x);
			pasos.push({ concepto: 'Diferencia (final − inicial)', formula: `${c.f(y)} − ${c.f(x)}`, valor: c.f(dif) });
			pasos.push({ concepto: 'Variación relativa', formula: `${c.f(dif)} ÷ ${c.f(Math.abs(x))} × 100`, valor: c.pct(p) });
			return {
				principal: { etiqueta: p >= 0 ? 'Aumento porcentual' : 'Disminución porcentual', valor: `${p > 0 ? '+' : ''}${c.pct(p)}` },
				resumen: [{ etiqueta: 'Diferencia absoluta', valor: c.f(dif) }],
				pasos,
				notas,
			};
		}
		const resultado = (x / 100) * y;
		pasos.push({ concepto: 'Convertir el porcentaje a decimal', formula: `${c.f(x)} ÷ 100`, valor: c.f(x / 100, 4) });
		pasos.push({ concepto: 'Multiplicar por Y', formula: `${c.f(x / 100, 4)} × ${c.f(y)}`, valor: c.f(resultado) });
		return { principal: { etiqueta: `El ${c.f(x)}% de ${c.f(y)} es`, valor: c.f(resultado) }, resumen: [], pasos, notas };
	},

	margen_ganancia(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const costo = num(v.costo);
		let precio: number;
		if (v.modo === 'desde_precio') {
			precio = num(v.precio_venta);
			pasos.push({ concepto: 'Precio de venta ingresado', valor: c.m(precio) });
		} else {
			const margen = num(v.margen_deseado) / 100;
			if (margen >= 1) {
				notas.push('El margen sobre la venta debe ser menor que 100%: con un margen del 100% el costo tendría que ser cero.');
				return { principal: { etiqueta: 'Precio de venta', valor: '—' }, resumen: [], pasos, notas };
			}
			precio = costo / (1 - margen);
			pasos.push({ concepto: 'Precio de venta sugerido', formula: `${c.m(costo)} ÷ (1 − ${c.pct(margen)})`, valor: c.m(precio) });
		}
		const ganancia = precio - costo;
		const margenVenta = precio !== 0 ? ganancia / precio : 0;
		const markup = costo !== 0 ? ganancia / costo : 0;
		pasos.push({ concepto: 'Ganancia neta por unidad', formula: `${c.m(precio)} − ${c.m(costo)}`, valor: c.m(ganancia) });
		pasos.push({ concepto: 'Margen sobre la venta', formula: `${c.m(ganancia)} ÷ ${c.m(precio)} × 100`, valor: c.pct(margenVenta) });
		pasos.push({ concepto: 'Markup sobre el costo', formula: `${c.m(ganancia)} ÷ ${c.m(costo)} × 100`, valor: c.pct(markup) });
		if (ganancia < 0) notas.push('El precio de venta es menor que el costo: estás vendiendo con pérdida.');
		return {
			principal: v.modo === 'desde_precio'
				? { etiqueta: 'Ganancia neta por unidad', valor: c.m(ganancia) }
				: { etiqueta: 'Precio de venta', valor: c.m(precio) },
			resumen: [
				{ etiqueta: 'Ganancia neta', valor: c.m(ganancia) },
				{ etiqueta: 'Margen sobre venta', valor: c.pct(margenVenta) },
				{ etiqueta: 'Markup sobre costo', valor: c.pct(markup) },
			],
			pasos,
			notas,
		};
	},

	descuento(c, v) {
		const pasos: Paso[] = [];
		const precio = num(v.precio_original);
		const d = num(v.porcentaje_descuento) / 100;
		const ahorro = precio * d;
		const final = precio - ahorro;
		pasos.push({ concepto: 'Precio original', valor: c.m(precio) });
		pasos.push({ concepto: `Descuento (${c.pct(d)})`, formula: `${c.m(precio)} × ${c.pct(d)}`, valor: `− ${c.m(ahorro)}` });
		pasos.push({ concepto: 'Precio final', formula: `${c.m(precio)} − ${c.m(ahorro)}`, valor: c.m(final) });
		return {
			principal: { etiqueta: 'Precio final', valor: c.m(final) },
			resumen: [
				{ etiqueta: 'Ahorro', valor: c.m(ahorro) },
				{ etiqueta: 'Pagas el', valor: c.pct(1 - d) },
			],
			pasos,
			notas: [],
		};
	},

	regla_de_tres(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const a = num(v.valor_a);
		const b = num(v.valor_b);
		const cc = num(v.valor_c);
		const inversa = v.tipo === 'inversa';
		pasos.push({ concepto: 'Planteamiento', formula: `${c.f(a)} → ${c.f(b)}  |  ${c.f(cc)} → X`, valor: inversa ? 'Inversa' : 'Directa' });
		const divisor = inversa ? cc : a;
		if (divisor === 0) {
			notas.push(`${inversa ? 'C' : 'A'} no puede ser cero: no se puede dividir entre cero.`);
			return { principal: { etiqueta: 'Resultado (X)', valor: '—' }, resumen: [], pasos, notas };
		}
		const x = inversa ? (a * b) / cc : (b * cc) / a;
		pasos.push({
			concepto: inversa ? 'X = (A × B) ÷ C' : 'X = (B × C) ÷ A',
			formula: inversa ? `(${c.f(a)} × ${c.f(b)}) ÷ ${c.f(cc)}` : `(${c.f(b)} × ${c.f(cc)}) ÷ ${c.f(a)}`,
			valor: c.f(x, 4),
		});
		return { principal: { etiqueta: 'Resultado (X)', valor: c.f(x) }, resumen: [], pasos, notas };
	},

	punto_equilibrio(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const fijos = num(v.costos_fijos);
		const precio = num(v.precio_unitario);
		const variable = num(v.costo_variable_unitario);
		const mc = precio - variable;
		pasos.push({ concepto: 'Margen de contribución unitario', formula: `${c.m(precio)} − ${c.m(variable)}`, valor: c.m(mc) });
		if (mc <= 0) {
			notas.push('El precio de venta debe ser mayor que el costo variable unitario; si no, cada venta aumenta la pérdida y no existe punto de equilibrio.');
			return { principal: { etiqueta: 'Unidades de equilibrio', valor: 'No existe' }, resumen: [], pasos, notas };
		}
		const unidades = fijos / mc;
		const ingresos = unidades * precio;
		const razon = mc / precio;
		pasos.push({ concepto: 'Unidades de equilibrio', formula: `${c.m(fijos)} ÷ ${c.m(mc)}`, valor: c.f(unidades) });
		pasos.push({ concepto: 'Razón de contribución', formula: `${c.m(mc)} ÷ ${c.m(precio)}`, valor: c.pct(razon) });
		pasos.push({ concepto: 'Ingresos de equilibrio', formula: `${c.f(unidades)} × ${c.m(precio)}`, valor: c.m(ingresos) });
		const redondeo = Math.ceil(unidades - 1e-9);
		if (redondeo !== unidades) notas.push(`En la práctica debes vender ${c.f(redondeo, 0)} unidades completas para cubrir todos los costos.`);
		return {
			principal: { etiqueta: 'Unidades de equilibrio', valor: c.f(redondeo, 0) },
			resumen: [
				{ etiqueta: 'Ingresos de equilibrio', valor: c.m(ingresos) },
				{ etiqueta: 'Margen de contribución', valor: c.m(mc) },
			],
			pasos,
			notas,
		};
	},

	roi(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const inversion = num(v.inversion_inicial);
		const retorno = num(v.retorno_total);
		const anios = num(v.anios);
		const ganancia = retorno - inversion;
		pasos.push({ concepto: 'Ganancia neta', formula: `${c.m(retorno)} − ${c.m(inversion)}`, valor: c.m(ganancia) });
		if (inversion <= 0) {
			notas.push('La inversión inicial debe ser mayor que cero.');
			return { principal: { etiqueta: 'ROI', valor: '—' }, resumen: [], pasos, notas };
		}
		const roi = ganancia / inversion;
		pasos.push({ concepto: 'ROI', formula: `${c.m(ganancia)} ÷ ${c.m(inversion)} × 100`, valor: c.pct(roi) });
		const resumen = [{ etiqueta: 'Ganancia neta', valor: c.m(ganancia) }];
		if (anios > 0 && retorno > 0) {
			const anual = Math.pow(retorno / inversion, 1 / anios) - 1;
			pasos.push({ concepto: 'ROI anualizado', formula: `(${c.m(retorno)} ÷ ${c.m(inversion)})^(1 ÷ ${c.n(anios)}) − 1`, valor: c.pct(anual) });
			resumen.push({ etiqueta: 'ROI anualizado', valor: c.pct(anual) });
		}
		if (ganancia < 0) notas.push('El ROI es negativo: la inversión generó pérdidas.');
		return { principal: { etiqueta: 'Retorno sobre la inversión (ROI)', valor: c.pct(roi) }, resumen, pasos, notas };
	},

	conversion_tasas(c, v) {
		const pasos: Paso[] = [];
		const tea = num(v.tea) / 100;
		const base = c.p.bases_dias_anio[String(v.base_dias)] ?? c.p.bases_dias_anio.comercial_360;
		const m = c.p.frecuencias_capitalizacion[String(v.capitalizacion)] ?? c.p.frecuencias_capitalizacion.mensual;
		pasos.push({ concepto: 'Tasa efectiva anual (TEA)', valor: c.pct(tea) });
		const tem = Math.pow(1 + tea, 1 / MESES_ANIO) - 1;
		pasos.push({ concepto: 'Tasa efectiva mensual (TEM)', formula: `(1 + ${c.pct(tea)})^(1/${MESES_ANIO}) − 1`, valor: `${c.f(tem * 100, 4)}%` });
		const periodo = Math.pow(1 + tea, 1 / m) - 1;
		const tna = periodo * m;
		pasos.push({ concepto: 'Tasa del periodo de capitalización', formula: `(1 + ${c.pct(tea)})^(1/${m}) − 1`, valor: `${c.f(periodo * 100, 4)}%` });
		pasos.push({ concepto: 'Tasa nominal anual (TNA)', formula: `${c.f(periodo * 100, 4)}% × ${m} periodos`, valor: `${c.f(tna * 100, 4)}%` });
		const diaria = Math.pow(1 + tea, 1 / base) - 1;
		pasos.push({ concepto: 'Tasa efectiva diaria', formula: `(1 + ${c.pct(tea)})^(1/${base}) − 1`, valor: `${c.f(diaria * 100, 6)}%` });
		return {
			principal: { etiqueta: 'Tasa efectiva mensual (TEM)', valor: `${c.f(tem * 100, 4)}%` },
			resumen: [
				{ etiqueta: 'Tasa nominal anual (TNA)', valor: `${c.f(tna * 100, 4)}%` },
				{ etiqueta: 'Tasa diaria', valor: `${c.f(diaria * 100, 6)}%` },
			],
			pasos,
			notas: ['La TNA depende de la capitalización elegida: con capitalización mensual, TNA = TEM × 12. La TEA siempre es mayor que la TNA cuando hay más de un periodo al año.'],
		};
	},

	inflacion(c, v) {
		const pasos: Paso[] = [];
		const monto = num(v.monto);
		const tasa = num(v.inflacion_anual) / 100;
		const anios = num(v.anios);
		const factor = Math.pow(1 + tasa, anios);
		pasos.push({ concepto: 'Factor de inflación acumulada', formula: `(1 + ${c.pct(tasa)})^${c.f(anios)}`, valor: c.f(factor, 4) });
		const futuro = monto * factor;
		pasos.push({ concepto: 'Monto necesario para mantener el poder de compra', formula: `${c.m(monto)} × ${c.f(factor, 4)}`, valor: c.m(futuro) });
		const real = monto / factor;
		pasos.push({ concepto: 'Poder de compra futuro de tu dinero actual', formula: `${c.m(monto)} ÷ ${c.f(factor, 4)}`, valor: c.m(real) });
		const perdida = monto - real;
		pasos.push({ concepto: 'Pérdida real de valor', formula: `${c.m(monto)} − ${c.m(real)}`, valor: `${c.m(perdida)} (${c.pct(monto ? perdida / monto : 0)})` });
		return {
			principal: { etiqueta: `Necesitarás dentro de ${c.f(anios)} años`, valor: c.m(futuro) },
			resumen: [
				{ etiqueta: 'Poder de compra real', valor: c.m(real) },
				{ etiqueta: 'Pérdida de valor', valor: c.pct(monto ? perdida / monto : 0) },
				{ etiqueta: 'Inflación acumulada', valor: c.pct(factor - 1) },
			],
			pasos,
			notas: ['Supone una inflación constante. Para proteger tus ahorros, la rentabilidad después de impuestos debe superar la inflación.'],
		};
	},

	// ───────────── México (LFT, LISR, LSS) ─────────────

	mx_resico(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const ingresos = num(v.ingresos_mes);
		const tabla = c.p.resico_tabla_mensual as { hasta: number; tasa: number }[];
		const fila = tabla.find((t) => ingresos <= t.hasta) ?? tabla[tabla.length - 1];
		pasos.push({ concepto: 'Ingresos cobrados en el mes (sin IVA)', valor: c.m(ingresos) });
		pasos.push({ concepto: 'Tasa aplicable (tabla mensual)', formula: `Ingresos hasta ${c.m(fila.hasta)}`, valor: c.pct(fila.tasa) });
		const isr = ingresos * fila.tasa;
		pasos.push({ concepto: 'ISR mensual', formula: `${c.m(ingresos)} × ${c.pct(fila.tasa)}`, valor: c.m(isr) });
		const retenido = bool(v.retencion_personas_morales) ? ingresos * c.p.resico_retencion_personas_morales : 0;
		if (retenido > 0) pasos.push({ concepto: `Retención de personas morales (${c.pct(c.p.resico_retencion_personas_morales)})`, formula: `${c.m(ingresos)} × ${c.pct(c.p.resico_retencion_personas_morales)}`, valor: `− ${c.m(retenido)}` });
		const pagar = Math.max(0, isr - retenido);
		pasos.push({ concepto: 'ISR a pagar en la declaración mensual', formula: retenido > 0 ? `${c.m(isr)} − ${c.m(retenido)}` : undefined, valor: c.m(pagar) });
		if (retenido > isr) notas.push(`La retención supera al ISR del mes en ${c.m(retenido - isr)}: ese excedente es un saldo a favor que puedes compensar o pedir en devolución.`);
		if (ingresos * MESES_ANIO > c.p.resico_limite_ingresos_anuales) notas.push(`Si tus ingresos del año superan ${c.m(c.p.resico_limite_ingresos_anuales)} dejas de tributar en RESICO.`);
		notas.push('La tasa se aplica sobre el total de ingresos cobrados del mes, sin deducir gastos. El pago se presenta a más tardar el día 17 del mes siguiente.');
		return {
			principal: { etiqueta: 'ISR RESICO a pagar', valor: c.m(pagar) },
			resumen: [
				{ etiqueta: 'Tasa', valor: c.pct(fila.tasa) },
				{ etiqueta: 'ISR del mes', valor: c.m(isr) },
				...(retenido > 0 ? [{ etiqueta: 'Ya retenido', valor: c.m(retenido) }] : []),
			],
			pasos,
			notas,
		};
	},

	mx_sdi(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const mx = datosMx(c);
		const sd = salarioDiarioMx(c, num(v.sueldo_mensual), pasos);
		const anios = Math.max(1, Math.floor(num(v.anios_antiguedad)) || 1);
		const dVac = diasVacacionesMx(c, anios);
		const dAgui = num(v.dias_aguinaldo);
		const prima = num(v.porcentaje_prima) / 100;
		pasos.push({ concepto: `Vacaciones según la LFT (año ${anios})`, valor: `${dVac} días` });
		const factor = 1 + (dAgui + dVac * prima) / c.p.dias_anio;
		pasos.push({
			concepto: 'Factor de integración',
			formula: `1 + (${c.f(dAgui)} días de aguinaldo + ${dVac} días × ${c.pct(prima)}) ÷ ${c.p.dias_anio}`,
			valor: c.f(factor, 4),
		});
		let sdi = sd * factor;
		pasos.push({ concepto: 'Salario diario integrado', formula: `${c.m(sd)} × ${c.f(factor, 4)}`, valor: c.m(sdi) });
		const tope = c.p.imss_tope_sbc_umas * mx.umaDiaria;
		if (sdi > tope) {
			notas.push(`El SDI supera el tope de ${c.p.imss_tope_sbc_umas} UMA (${c.m(tope)}): para IMSS e Infonavit se cotiza con ese tope.`);
			sdi = tope;
			pasos.push({ concepto: `SDI topado a ${c.p.imss_tope_sbc_umas} UMA`, valor: c.m(sdi) });
		}
		notas.push('Factor con las prestaciones mínimas de ley. Si recibes vales, bonos fijos u otras prestaciones, tu SDI real es mayor.');
		return {
			principal: { etiqueta: 'Salario diario integrado (SDI)', valor: c.m(sdi) },
			resumen: [
				{ etiqueta: 'Factor de integración', valor: c.f(factor, 4) },
				{ etiqueta: 'Salario diario', valor: c.m(sd) },
				{ etiqueta: 'SDI mensual (× 30)', valor: c.m(sdi * c.p.dias_mes_salario) },
			],
			pasos,
			notas,
		};
	},

	mx_aguinaldo(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const mx = datosMx(c);
		const sueldo = num(v.sueldo_mensual);
		const sd = salarioDiarioMx(c, sueldo, pasos);
		const dias = num(v.dias_aguinaldo);
		const trabajados = num(v.dias_trabajados);
		const bruto = sd * dias * (trabajados / c.p.dias_anio);
		pasos.push({
			concepto: 'Aguinaldo bruto',
			formula: `${c.m(sd)} × ${c.f(dias)} días × (${c.f(trabajados)} ÷ ${c.p.dias_anio})`,
			valor: c.m(bruto),
		});
		const tope = c.p.aguinaldo_exento_umas * mx.umaDiaria;
		const exento = Math.min(bruto, tope);
		const gravado = bruto - exento;
		pasos.push({ concepto: `Parte exenta (hasta ${c.p.aguinaldo_exento_umas} UMA)`, formula: `${c.p.aguinaldo_exento_umas} × ${c.m(mx.umaDiaria)} = ${c.m(tope)}`, valor: c.m(exento) });
		pasos.push({ concepto: 'Parte gravada', formula: `${c.m(bruto)} − ${c.m(exento)}`, valor: c.m(gravado) });
		const isrConAguinaldo = isrMensualMx(c, sueldo + gravado);
		const isrSinAguinaldo = isrMensualMx(c, sueldo);
		const isr = Math.max(0, isrConAguinaldo - isrSinAguinaldo);
		pasos.push({
			concepto: 'ISR estimado sobre la parte gravada',
			formula: `ISR(${c.m(sueldo + gravado)}) − ISR(${c.m(sueldo)}) = ${c.m(isrConAguinaldo)} − ${c.m(isrSinAguinaldo)}`,
			valor: `− ${c.m(isr)}`,
		});
		const neto = bruto - isr;
		pasos.push({ concepto: 'Aguinaldo neto estimado', valor: c.m(neto) });
		if (dias < c.p.aguinaldo_dias_minimos) notas.push(`La ley establece un mínimo de ${c.p.aguinaldo_dias_minimos} días de aguinaldo.`);
		notas.push('El ISR se estima sumando la parte gravada al sueldo del mes (artículo 96 LISR); tu patrón puede usar el cálculo opcional del artículo 174 del Reglamento.');
		return {
			principal: { etiqueta: 'Aguinaldo neto estimado', valor: c.m(neto) },
			resumen: [
				{ etiqueta: 'Aguinaldo bruto', valor: c.m(bruto) },
				{ etiqueta: 'Exento de ISR', valor: c.m(exento) },
				{ etiqueta: 'Gravado', valor: c.m(gravado) },
			],
			pasos,
			notas,
		};
	},

	mx_finiquito(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const sueldo = num(v.sueldo_mensual);
		const sd = salarioDiarioMx(c, sueldo, pasos);
		const noPagados = num(v.dias_no_pagados);
		const salarioPendiente = sd * noPagados;
		pasos.push({ concepto: 'Salario de días trabajados no pagados', formula: `${c.m(sd)} × ${c.f(noPagados)} días`, valor: c.m(salarioPendiente) });
		const trabajadosAnio = num(v.dias_trabajados_anio);
		const aguinaldo = sd * c.p.aguinaldo_dias_minimos * (trabajadosAnio / c.p.dias_anio);
		pasos.push({
			concepto: 'Aguinaldo proporcional',
			formula: `${c.m(sd)} × ${c.p.aguinaldo_dias_minimos} días × (${c.f(trabajadosAnio)} ÷ ${c.p.dias_anio})`,
			valor: c.m(aguinaldo),
		});
		const anios = Math.floor(num(v.anios_antiguedad));
		const diasAniv = num(v.dias_desde_aniversario);
		const diasPeriodo = diasVacacionesMx(c, anios + 1);
		const vacProp = diasPeriodo * (diasAniv / c.p.dias_anio);
		pasos.push({
			concepto: `Días de vacaciones proporcionales (año ${anios + 1} = ${diasPeriodo} días)`,
			formula: `${diasPeriodo} × (${c.f(diasAniv)} ÷ ${c.p.dias_anio})`,
			valor: c.f(vacProp, 2),
		});
		const pendientes = num(v.dias_vacaciones_pendientes);
		const diasVac = vacProp + pendientes;
		const vacaciones = sd * diasVac;
		pasos.push({
			concepto: 'Pago de vacaciones',
			formula: `${c.m(sd)} × (${c.f(vacProp, 2)} proporcionales + ${c.f(pendientes)} pendientes)`,
			valor: c.m(vacaciones),
		});
		const prima = vacaciones * c.p.prima_vacacional_minima;
		pasos.push({ concepto: `Prima vacacional (${c.pct(c.p.prima_vacacional_minima)})`, formula: `${c.m(vacaciones)} × ${c.pct(c.p.prima_vacacional_minima)}`, valor: c.m(prima) });
		const total = salarioPendiente + aguinaldo + vacaciones + prima;
		pasos.push({ concepto: 'Total del finiquito (bruto)', valor: c.m(total) });
		notas.push('El finiquito corresponde siempre, también por renuncia. Si te despiden sin causa justificada, además te corresponde la liquidación (indemnización).');
		notas.push('Montos brutos: el aguinaldo y la prima vacacional tienen una parte exenta de ISR y el resto puede tener retención.');
		return {
			principal: { etiqueta: 'Total del finiquito', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Aguinaldo proporcional', valor: c.m(aguinaldo) },
				{ etiqueta: 'Vacaciones', valor: c.m(vacaciones) },
				{ etiqueta: 'Prima vacacional', valor: c.m(prima) },
				{ etiqueta: 'Salario pendiente', valor: c.m(salarioPendiente) },
			],
			pasos,
			notas,
		};
	},

	mx_liquidacion(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const mx = datosMx(c);
		const sueldo = num(v.sueldo_mensual);
		const sd = salarioDiarioMx(c, sueldo, pasos);
		const anios = num(v.anios_antiguedad);
		const constitucional = sd * c.p.indemnizacion_constitucional_dias;
		pasos.push({ concepto: 'Indemnización constitucional (3 meses)', formula: `${c.m(sd)} × ${c.p.indemnizacion_constitucional_dias} días`, valor: c.m(constitucional) });
		const incluir20 = bool(v.incluir_20_dias);
		const veinte = incluir20 ? sd * c.p.indemnizacion_dias_por_anio * anios : 0;
		pasos.push({
			concepto: `${c.p.indemnizacion_dias_por_anio} días por año de servicio`,
			formula: incluir20 ? `${c.m(sd)} × ${c.p.indemnizacion_dias_por_anio} × ${c.f(anios)} años` : 'No incluido',
			valor: c.m(veinte),
		});
		const base = basePrimaAntiguedadMx(c, sd, mx);
		const primaAnt = base * c.p.prima_antiguedad_dias_por_anio * anios;
		pasos.push({
			concepto: `Prima de antigüedad (${c.p.prima_antiguedad_dias_por_anio} días por año)`,
			formula: `${c.m(base)} × ${c.p.prima_antiguedad_dias_por_anio} × ${c.f(anios)} años`,
			valor: c.m(primaAnt),
		});
		const trabajadosAnio = num(v.dias_trabajados_anio);
		const aguinaldo = sd * c.p.aguinaldo_dias_minimos * (trabajadosAnio / c.p.dias_anio);
		pasos.push({ concepto: 'Aguinaldo proporcional', formula: `${c.m(sd)} × ${c.p.aguinaldo_dias_minimos} × (${c.f(trabajadosAnio)} ÷ ${c.p.dias_anio})`, valor: c.m(aguinaldo) });
		const completos = Math.floor(anios);
		const diasAniv = num(v.dias_desde_aniversario);
		const diasPeriodo = diasVacacionesMx(c, completos + 1);
		const vacaciones = sd * diasPeriodo * (diasAniv / c.p.dias_anio);
		pasos.push({
			concepto: `Vacaciones proporcionales (año ${completos + 1} = ${diasPeriodo} días)`,
			formula: `${c.m(sd)} × ${diasPeriodo} × (${c.f(diasAniv)} ÷ ${c.p.dias_anio})`,
			valor: c.m(vacaciones),
		});
		const prima = vacaciones * c.p.prima_vacacional_minima;
		pasos.push({ concepto: `Prima vacacional (${c.pct(c.p.prima_vacacional_minima)})`, formula: `${c.m(vacaciones)} × ${c.pct(c.p.prima_vacacional_minima)}`, valor: c.m(prima) });
		const indemnizaciones = constitucional + veinte;
		const proporcionales = aguinaldo + vacaciones + prima;
		const total = indemnizaciones + primaAnt + proporcionales;
		pasos.push({ concepto: 'Total de la liquidación (bruto)', valor: c.m(total) });
		notas.push('Por ley, las indemnizaciones se calculan con el salario diario integrado (que incluye prestaciones); aquí se usa el salario diario base como estimación conservadora.');
		if (incluir20) notas.push('Los 20 días por año proceden cuando el patrón se niega a reinstalarte (artículos 49 y 50 LFT); en negociaciones suelen incluirse.');
		return {
			principal: { etiqueta: 'Total de la liquidación', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Indemnizaciones', valor: c.m(indemnizaciones) },
				{ etiqueta: 'Prima de antigüedad', valor: c.m(primaAnt) },
				{ etiqueta: 'Partes proporcionales', valor: c.m(proporcionales) },
			],
			pasos,
			notas,
		};
	},

	mx_prima_vacacional(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const mx = datosMx(c);
		const sueldo = num(v.sueldo_mensual);
		const sd = salarioDiarioMx(c, sueldo, pasos);
		const anios = Math.floor(num(v.anios_antiguedad));
		if (anios < 1) notas.push('Las vacaciones se generan al cumplir el primer año; antes de eso solo corresponden de forma proporcional al terminar la relación laboral.');
		const dias = diasVacacionesMx(c, Math.max(1, anios));
		pasos.push({ concepto: `Días de vacaciones (tabla LFT, ${Math.max(1, anios)} año(s))`, valor: `${dias} días` });
		const pct = num(v.porcentaje_prima) / 100;
		if (pct < c.p.prima_vacacional_minima) notas.push(`La prima vacacional mínima por ley es del ${c.pct(c.p.prima_vacacional_minima)}.`);
		const pagoVacaciones = sd * dias;
		pasos.push({ concepto: 'Salario de los días de vacaciones', formula: `${c.m(sd)} × ${dias} días`, valor: c.m(pagoVacaciones) });
		const prima = pagoVacaciones * pct;
		pasos.push({ concepto: `Prima vacacional (${c.pct(pct)})`, formula: `${c.m(pagoVacaciones)} × ${c.pct(pct)}`, valor: c.m(prima) });
		const tope = c.p.prima_vacacional_exenta_umas * mx.umaDiaria;
		const exento = Math.min(prima, tope);
		pasos.push({ concepto: `Parte exenta de ISR (hasta ${c.p.prima_vacacional_exenta_umas} UMA)`, formula: `${c.p.prima_vacacional_exenta_umas} × ${c.m(mx.umaDiaria)} = ${c.m(tope)}`, valor: c.m(exento) });
		pasos.push({ concepto: 'Parte gravada', formula: `${c.m(prima)} − ${c.m(exento)}`, valor: c.m(prima - exento) });
		return {
			principal: { etiqueta: 'Prima vacacional bruta', valor: c.m(prima) },
			resumen: [
				{ etiqueta: 'Días de vacaciones', valor: `${dias} días` },
				{ etiqueta: 'Exento de ISR', valor: c.m(exento) },
				{ etiqueta: 'Gravado', valor: c.m(prima - exento) },
			],
			pasos,
			notas,
		};
	},

	mx_sueldo_neto(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const mx = datosMx(c);
		const sueldo = num(v.sueldo_mensual);
		pasos.push({ concepto: 'Sueldo mensual bruto', valor: c.m(sueldo) });
		const isr = isrMensualMx(c, sueldo, pasos);
		const s = c.p.subsidio_empleo;
		const subsidio = sueldo <= s.limite_ingresos_mensuales ? s.porcentaje_uma_mensual * mx.umaMensual : 0;
		pasos.push({
			concepto: 'Subsidio para el empleo',
			formula: subsidio > 0 ? `${c.pct(s.porcentaje_uma_mensual)} × ${c.m(mx.umaMensual)}` : `Sueldo mayor a ${c.m(s.limite_ingresos_mensuales)}`,
			valor: c.m(subsidio),
		});
		const isrRetenido = Math.max(0, isr - subsidio);
		pasos.push({ concepto: 'ISR a retener', formula: `${c.m(isr)} − ${c.m(subsidio)}`, valor: `− ${c.m(isrRetenido)}` });
		const imss = cuotaObreraImssMx(c, sueldo, mx, pasos, notas);
		const neto = sueldo - isrRetenido - imss;
		pasos.push({ concepto: 'Sueldo neto mensual', formula: `${c.m(sueldo)} − ${c.m(isrRetenido)} − ${c.m(imss)}`, valor: c.m(neto) });
		return {
			principal: { etiqueta: 'Sueldo neto mensual', valor: c.m(neto) },
			resumen: [
				{ etiqueta: 'ISR retenido', valor: c.m(isrRetenido) },
				{ etiqueta: 'Cuota IMSS', valor: c.m(imss) },
			],
			pasos,
			notas,
		};
	},

	mx_iva(c, v) {
		const pasos: Paso[] = [];
		const monto = num(v.monto);
		const tasa = c.p.iva_tasa;
		let subtotal: number;
		let iva: number;
		let total: number;
		if (v.modo === 'desglosar_iva') {
			total = monto;
			subtotal = total / (1 + tasa);
			iva = total - subtotal;
			pasos.push({ concepto: 'Total con IVA', valor: c.m(total) });
			pasos.push({ concepto: 'Subtotal (sin IVA)', formula: `${c.m(total)} ÷ (1 + ${c.pct(tasa)})`, valor: c.m(subtotal) });
			pasos.push({ concepto: `IVA (${c.pct(tasa)})`, formula: `${c.m(total)} − ${c.m(subtotal)}`, valor: c.m(iva) });
		} else {
			subtotal = monto;
			iva = subtotal * tasa;
			total = subtotal + iva;
			pasos.push({ concepto: 'Subtotal (sin IVA)', valor: c.m(subtotal) });
			pasos.push({ concepto: `IVA (${c.pct(tasa)})`, formula: `${c.m(subtotal)} × ${c.pct(tasa)}`, valor: c.m(iva) });
			pasos.push({ concepto: 'Total con IVA', formula: `${c.m(subtotal)} + ${c.m(iva)}`, valor: c.m(total) });
		}
		return {
			principal: v.modo === 'desglosar_iva' ? { etiqueta: `IVA ${c.pct(tasa)} incluido`, valor: c.m(iva) } : { etiqueta: 'Total con IVA', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Subtotal', valor: c.m(subtotal) },
				{ etiqueta: `IVA ${c.pct(tasa)}`, valor: c.m(iva) },
				{ etiqueta: 'Total', valor: c.m(total) },
			],
			pasos,
			notas: [],
		};
	},

	mx_horas_extra(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const sueldo = num(v.sueldo_mensual);
		const sd = salarioDiarioMx(c, sueldo, pasos);
		const hora = sd / c.p.horas_jornada_diurna;
		pasos.push({ concepto: 'Valor de la hora normal', formula: `${c.m(sd)} ÷ ${c.p.horas_jornada_diurna} horas`, valor: c.m(hora) });
		const maxDobles = c.p.horas_extra_dobles_max_semana;
		let dobles = num(v.horas_dobles);
		let triples = num(v.horas_triples);
		if (dobles > maxDobles) {
			notas.push(`Solo las primeras ${maxDobles} horas extra de la semana se pagan dobles; el excedente (${c.f(dobles - maxDobles)} h) se pagó como triple.`);
			triples += dobles - maxDobles;
			dobles = maxDobles;
		}
		const fD = c.p.horas_extra_factor_doble;
		const fT = c.p.horas_extra_factor_triple;
		const pagoDobles = dobles * hora * fD;
		const pagoTriples = triples * hora * fT;
		pasos.push({ concepto: 'Horas extra dobles', formula: `${c.f(dobles)} h × ${c.m(hora)} × ${fD}`, valor: c.m(pagoDobles) });
		pasos.push({ concepto: 'Horas extra triples', formula: `${c.f(triples)} h × ${c.m(hora)} × ${fT}`, valor: c.m(pagoTriples) });
		const total = pagoDobles + pagoTriples;
		pasos.push({ concepto: 'Total por horas extra de la semana', valor: c.m(total) });
		return {
			principal: { etiqueta: 'Pago por horas extra (semana)', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Hora normal', valor: c.m(hora) },
				{ etiqueta: 'Horas dobles', valor: c.m(pagoDobles) },
				{ etiqueta: 'Horas triples', valor: c.m(pagoTriples) },
			],
			pasos,
			notas,
		};
	},

	mx_prima_antiguedad(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const mx = datosMx(c);
		const sueldo = num(v.sueldo_mensual);
		const sd = salarioDiarioMx(c, sueldo, pasos);
		const anios = num(v.anios_servicio);
		const base = basePrimaAntiguedadMx(c, sd, mx, pasos);
		const minRenuncia = c.p.prima_antiguedad_anios_minimos_renuncia;
		if (v.motivo === 'renuncia' && anios < minRenuncia) {
			notas.push(`En renuncia voluntaria la prima de antigüedad solo procede con al menos ${minRenuncia} años de servicio.`);
			pasos.push({ concepto: 'Prima de antigüedad', formula: `Renuncia con menos de ${minRenuncia} años`, valor: c.m(0) });
			return {
				principal: { etiqueta: 'Prima de antigüedad', valor: c.m(0) },
				resumen: [{ etiqueta: 'Salario base topado', valor: c.m(base) }],
				pasos,
				notas,
			};
		}
		const dias = c.p.prima_antiguedad_dias_por_anio * anios;
		pasos.push({ concepto: 'Días correspondientes', formula: `${c.p.prima_antiguedad_dias_por_anio} días × ${c.f(anios)} años`, valor: `${c.f(dias, 2)} días` });
		const total = base * dias;
		pasos.push({ concepto: 'Prima de antigüedad', formula: `${c.m(base)} × ${c.f(dias, 2)} días`, valor: c.m(total) });
		return {
			principal: { etiqueta: 'Prima de antigüedad', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Salario base topado', valor: c.m(base) },
				{ etiqueta: 'Días', valor: c.f(dias, 2) },
			],
			pasos,
			notas,
		};
	},

	// ───────────── España (ET, LGSS, LIRPF) ─────────────

	es_sueldo_neto(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const bruto = num(v.salario_bruto_anual);
		const pagas = num(v.pagas) || c.p.pagas_ordinarias_anuales;
		const hijos = Math.max(0, Math.floor(num(v.hijos)));
		pasos.push({ concepto: 'Salario bruto anual', valor: c.m(bruto) });
		const ss = cotizacionesEs(c, bruto, pasos, notas);
		const irpf = retencionIrpfEs(c, bruto, ss, hijos, pasos, notas);
		const neto = bruto - ss - irpf.importe;
		pasos.push({ concepto: 'Sueldo neto anual', formula: `${c.m(bruto)} − ${c.m(ss)} − ${c.m(irpf.importe)}`, valor: c.m(neto) });
		const mensual = neto / pagas;
		pasos.push({ concepto: `Sueldo neto por paga (${c.f(pagas)} pagas)`, formula: `${c.m(neto)} ÷ ${c.f(pagas)}`, valor: c.m(mensual) });
		notas.push('Cálculo estimado con la escala general estatal + autonómica de referencia. Tu comunidad autónoma, tu edad, discapacidad o pensiones compensatorias pueden variar la retención real.');
		return {
			principal: { etiqueta: `Sueldo neto mensual (${c.f(pagas)} pagas)`, valor: c.m(mensual) },
			resumen: [
				{ etiqueta: 'Neto anual', valor: c.m(neto) },
				{ etiqueta: 'Seguridad Social', valor: c.m(ss) },
				{ etiqueta: `IRPF (${c.pct(irpf.tipo)})`, valor: c.m(irpf.importe) },
			],
			pasos,
			notas,
		};
	},

	es_finiquito(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const mensual = num(v.salario_bruto_mensual);
		const diario = mensual / c.p.dias_mes_salario;
		pasos.push({ concepto: 'Salario diario', formula: `${c.m(mensual)} ÷ ${c.p.dias_mes_salario} días`, valor: c.m(diario) });
		const diasMes = num(v.dias_trabajados_mes);
		const salarioDias = diario * diasMes;
		pasos.push({ concepto: 'Salario de los días trabajados del mes', formula: `${c.m(diario)} × ${c.f(diasMes)} días`, valor: c.m(salarioDias) });
		const diasVac = num(v.dias_vacaciones);
		const vacaciones = diario * diasVac;
		pasos.push({ concepto: 'Vacaciones devengadas y no disfrutadas', formula: `${c.m(diario)} × ${c.f(diasVac)} días`, valor: c.m(vacaciones) });
		const prorrateadas = bool(v.pagas_prorrateadas);
		const meses = num(v.meses_paga_extra);
		const pagaExtra = prorrateadas ? 0 : mensual * meses * (c.p.pagas_extra_anuales / MESES_ANIO);
		pasos.push({
			concepto: 'Parte proporcional de pagas extra',
			formula: prorrateadas
				? 'Pagas prorrateadas: ya cobradas cada mes'
				: `${c.m(mensual)} × ${c.f(meses)} meses × (${c.p.pagas_extra_anuales} pagas ÷ ${MESES_ANIO})`,
			valor: c.m(pagaExtra),
		});
		const total = salarioDias + vacaciones + pagaExtra;
		pasos.push({ concepto: 'Total bruto del finiquito', valor: c.m(total) });
		notas.push('El finiquito se paga siempre que termina la relación laboral, también por baja voluntaria. Es un importe bruto: se le aplican cotizaciones e IRPF (salvo a las indemnizaciones exentas).');
		notas.push(`Se tiene derecho a ${c.p.vacaciones_dias_naturales_anuales} días naturales de vacaciones al año como mínimo (artículo 38 del Estatuto de los Trabajadores).`);
		return {
			principal: { etiqueta: 'Total bruto del finiquito', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Días trabajados', valor: c.m(salarioDias) },
				{ etiqueta: 'Vacaciones', valor: c.m(vacaciones) },
				{ etiqueta: 'Pagas extra', valor: c.m(pagaExtra) },
			],
			pasos,
			notas,
		};
	},

	es_indemnizacion_despido(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const anual = num(v.salario_bruto_anual);
		const anios = num(v.anios_antiguedad);
		const tipo = c.p.despido_tipos[String(v.tipo_despido)] ?? c.p.despido_tipos.improcedente;
		const diario = anual / c.p.dias_anio;
		pasos.push({ concepto: 'Salario diario regulador', formula: `${c.m(anual)} ÷ ${c.p.dias_anio} días`, valor: c.m(diario) });
		const dias = tipo.dias_por_anio * anios;
		pasos.push({ concepto: 'Días de indemnización', formula: `${tipo.dias_por_anio} días × ${c.f(anios)} años`, valor: `${c.f(dias, 2)} días` });
		const bruto = diario * dias;
		pasos.push({ concepto: 'Indemnización sin tope', formula: `${c.m(diario)} × ${c.f(dias, 2)} días`, valor: c.m(bruto) });
		let total = bruto;
		if (tipo.tope_mensualidades) {
			const tope = (anual / MESES_ANIO) * tipo.tope_mensualidades;
			total = Math.min(bruto, tope);
			pasos.push({
				concepto: `Tope de ${tipo.tope_mensualidades} mensualidades`,
				formula: `${c.m(anual / MESES_ANIO)} × ${tipo.tope_mensualidades} = ${c.m(tope)}`,
				valor: bruto > tope ? 'Se aplica el tope' : 'No se alcanza',
			});
		}
		pasos.push({ concepto: 'Indemnización total', valor: c.m(total) });
		if (v.tipo_despido === 'improcedente') notas.push('Si tu contrato es anterior al 12 de febrero de 2012, el tiempo trabajado hasta esa fecha se indemniza a 45 días por año (régimen transitorio de la reforma laboral).');
		notas.push('La indemnización legal por despido está exenta de IRPF hasta 180.000 € (artículo 7.e de la Ley del IRPF). Los periodos inferiores a un año se prorratean por meses.');
		return {
			principal: { etiqueta: 'Indemnización por despido', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Salario diario', valor: c.m(diario) },
				{ etiqueta: 'Días aplicables', valor: c.f(dias, 2) },
			],
			pasos,
			notas,
		};
	},

	es_paro(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const base = num(v.base_reguladora_diaria);
		const cotizados = num(v.dias_cotizados);
		const hijos = Math.max(0, Math.floor(num(v.hijos)));
		const d = c.p.desempleo;
		const escala = d.escala_duracion as { dias_cotizados_desde: number; dias_prestacion: number }[];
		const fila = [...escala].reverse().find((t) => cotizados >= t.dias_cotizados_desde);
		const duracion = fila?.dias_prestacion ?? 0;
		pasos.push({ concepto: 'Duración de la prestación', formula: `${c.f(cotizados)} días cotizados en los últimos 6 años`, valor: `${duracion} días` });
		if (!duracion) {
			notas.push(`Necesitas al menos ${escala[0].dias_cotizados_desde} días cotizados en los últimos 6 años para la prestación contributiva. Puede corresponderte un subsidio por desempleo.`);
			return { principal: { etiqueta: 'Prestación por desempleo', valor: 'Sin derecho a prestación contributiva' }, resumen: [], pasos, notas };
		}
		const ipremMensual = Number(c.p[`iprem_mensual_${c.meta.anio_fiscal}`]);
		const ipremTopes = (ipremMensual * c.p.pagas_ordinarias_anuales) / MESES_ANIO;
		pasos.push({ concepto: 'IPREM con pagas extra (referencia de topes)', formula: `${c.m(ipremMensual)} × ${c.p.pagas_ordinarias_anuales} ÷ ${MESES_ANIO}`, valor: c.m(ipremTopes) });
		const pctMin = hijos > 0 ? d.tope_minimo_con_hijos : d.tope_minimo_sin_hijos;
		const pctMax = hijos === 0 ? d.tope_maximo_sin_hijos : hijos === 1 ? d.tope_maximo_un_hijo : d.tope_maximo_dos_hijos;
		const minimo = ipremTopes * pctMin;
		const maximo = ipremTopes * pctMax;
		pasos.push({ concepto: 'Tope mínimo y máximo mensual', formula: `${c.pct(pctMin)} y ${c.pct(pctMax)} del IPREM`, valor: `${c.m(minimo)} – ${c.m(maximo)}` });
		const mensualBase = base * c.p.dias_mes_salario;
		const tramo = (pct: number) => Math.min(maximo, Math.max(minimo, mensualBase * pct));
		const primero = tramo(d.porcentaje_primeros_dias);
		const despues = tramo(d.porcentaje_resto);
		pasos.push({
			concepto: `Primeros ${d.dias_porcentaje_inicial} días (${c.pct(d.porcentaje_primeros_dias)})`,
			formula: `${c.m(base)} × ${c.p.dias_mes_salario} × ${c.pct(d.porcentaje_primeros_dias)}, con topes`,
			valor: c.m(primero),
		});
		const diasIniciales = Math.min(duracion, d.dias_porcentaje_inicial);
		const diasResto = duracion - diasIniciales;
		pasos.push({
			concepto: `Desde el día ${d.dias_porcentaje_inicial + 1} (${c.pct(d.porcentaje_resto)})`,
			formula: `${c.m(base)} × ${c.p.dias_mes_salario} × ${c.pct(d.porcentaje_resto)}, con topes`,
			valor: diasResto > 0 ? c.m(despues) : 'No aplica',
		});
		const total = (primero * diasIniciales + despues * diasResto) / c.p.dias_mes_salario;
		pasos.push({ concepto: 'Total bruto estimado de la prestación', formula: `${c.m(primero)} × ${diasIniciales / c.p.dias_mes_salario} meses + ${c.m(despues)} × ${diasResto / c.p.dias_mes_salario} meses`, valor: c.m(total) });
		notas.push('Importes brutos con jornada completa. El SEPE descuenta la cotización a la Seguridad Social del trabajador y, si procede, la retención de IRPF.');
		return {
			principal: { etiqueta: 'Paro mensual (primeros 180 días)', valor: c.m(primero) },
			resumen: [
				{ etiqueta: 'Duración', valor: `${duracion} días` },
				{ etiqueta: 'Desde el día 181', valor: diasResto > 0 ? c.m(despues) : 'No aplica' },
				{ etiqueta: 'Total estimado', valor: c.m(total) },
			],
			pasos,
			notas,
		};
	},

	es_iva(c, v) {
		const pasos: Paso[] = [];
		const importe = num(v.importe);
		const tasa = c.p.iva_tipos[String(v.tipo_iva)] ?? c.p.iva_tipos.general;
		let base: number;
		let cuota: number;
		let total: number;
		if (v.modo === 'desglosar_iva') {
			total = importe;
			base = total / (1 + tasa);
			cuota = total - base;
			pasos.push({ concepto: 'Total con IVA incluido', valor: c.m(total) });
			pasos.push({ concepto: 'Base imponible', formula: `${c.m(total)} ÷ (1 + ${c.pct(tasa)})`, valor: c.m(base) });
			pasos.push({ concepto: `Cuota de IVA (${c.pct(tasa)})`, formula: `${c.m(total)} − ${c.m(base)}`, valor: c.m(cuota) });
		} else {
			base = importe;
			cuota = base * tasa;
			total = base + cuota;
			pasos.push({ concepto: 'Base imponible', valor: c.m(base) });
			pasos.push({ concepto: `Cuota de IVA (${c.pct(tasa)})`, formula: `${c.m(base)} × ${c.pct(tasa)}`, valor: c.m(cuota) });
			pasos.push({ concepto: 'Total con IVA', formula: `${c.m(base)} + ${c.m(cuota)}`, valor: c.m(total) });
		}
		return {
			principal: v.modo === 'desglosar_iva' ? { etiqueta: `IVA ${c.pct(tasa)} incluido`, valor: c.m(cuota) } : { etiqueta: 'Total con IVA', valor: c.m(total) },
			resumen: [
				{ etiqueta: 'Base imponible', valor: c.m(base) },
				{ etiqueta: `IVA ${c.pct(tasa)}`, valor: c.m(cuota) },
				{ etiqueta: 'Total', valor: c.m(total) },
			],
			pasos,
			notas: [],
		};
	},

	es_paga_extra(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const mensual = num(v.salario_bruto_mensual);
		const periodo = c.p.paga_extra_periodos_meses[String(v.periodo_devengo)] ?? c.p.paga_extra_periodos_meses.semestral;
		const meses = Math.min(num(v.meses_devengados), periodo);
		const bruta = mensual * (meses / periodo);
		pasos.push({ concepto: 'Paga extra bruta proporcional', formula: `${c.m(mensual)} × (${c.f(meses)} ÷ ${periodo} meses)`, valor: c.m(bruta) });
		const tasaSs = tasaSsTrabajadorEs(c);
		const ss = bruta * tasaSs;
		pasos.push({ concepto: `Cotizaciones del trabajador (${c.pct(tasaSs)})`, formula: `${c.m(bruta)} × ${c.pct(tasaSs)}`, valor: `− ${c.m(ss)}` });
		const anual = mensual * c.p.pagas_ordinarias_anuales;
		const ssAnual = Math.min(anual, Number(c.p[`base_maxima_cotizacion_mensual_${c.meta.anio_fiscal}`]) * MESES_ANIO) * tasaSs;
		const irpfAnual = retencionIrpfEs(c, anual, ssAnual, Math.max(0, Math.floor(num(v.hijos))), [], []);
		const irpf = bruta * irpfAnual.tipo;
		pasos.push({ concepto: `Retención de IRPF estimada (${c.pct(irpfAnual.tipo)})`, formula: `Tipo calculado sobre ${c.m(anual)} anuales (${c.p.pagas_ordinarias_anuales} pagas)`, valor: `− ${c.m(irpf)}` });
		const neta = bruta - ss - irpf;
		pasos.push({ concepto: 'Paga extra neta estimada', formula: `${c.m(bruta)} − ${c.m(ss)} − ${c.m(irpf)}`, valor: c.m(neta) });
		notas.push('Por ley hay dos pagas extraordinarias al año (artículo 31 del Estatuto de los Trabajadores); el convenio fija su importe y fechas, normalmente junio y diciembre.');
		return {
			principal: { etiqueta: 'Paga extra neta estimada', valor: c.m(neta) },
			resumen: [
				{ etiqueta: 'Paga extra bruta', valor: c.m(bruta) },
				{ etiqueta: 'Seguridad Social', valor: c.m(ss) },
				{ etiqueta: 'IRPF', valor: c.m(irpf) },
			],
			pasos,
			notas,
		};
	},

	es_cuota_autonomos(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const a = c.p.autonomos;
		const tipos = a.tipos as Record<string, number>;
		const tipoTotal = Object.values(tipos).reduce((s, t) => s + t, 0);
		if (bool(v.tarifa_plana)) {
			pasos.push({ concepto: 'Tarifa plana de nuevos autónomos', formula: `Primeros ${a.tarifa_plana_meses} meses de alta`, valor: c.m(a.tarifa_plana_cuota) });
			notas.push(`La tarifa plana dura ${a.tarifa_plana_meses} meses y puede prorrogarse otros ${a.tarifa_plana_meses} si tus rendimientos netos no superan el SMI. Confirma el importe exacto (con el MEI) en el simulador de la Seguridad Social.`);
			return {
				principal: { etiqueta: 'Cuota mensual con tarifa plana', valor: c.m(a.tarifa_plana_cuota) },
				resumen: [{ etiqueta: 'Duración', valor: `${a.tarifa_plana_meses} meses` }],
				pasos,
				notas,
			};
		}
		const rn = num(v.rendimientos_netos_mensuales);
		const computable = rn * (1 - a.deduccion_gastos_genericos);
		pasos.push({
			concepto: `Rendimiento computable (deducción de gastos genéricos del ${c.pct(a.deduccion_gastos_genericos)})`,
			formula: `${c.m(rn)} × (1 − ${c.pct(a.deduccion_gastos_genericos)})`,
			valor: c.m(computable),
		});
		const tabla = a.tabla_tramos as { tramo: string; hasta: number | null; base_minima: number }[];
		const fila = tabla.find((t) => t.hasta === null || computable <= t.hasta) ?? tabla[tabla.length - 1];
		pasos.push({ concepto: 'Tramo de cotización', formula: fila.hasta === null ? 'Último tramo' : `Rendimientos hasta ${c.m(fila.hasta)}`, valor: fila.tramo });
		pasos.push({ concepto: 'Base mínima de cotización', valor: c.m(fila.base_minima) });
		const cuota = fila.base_minima * tipoTotal;
		pasos.push({ concepto: `Cuota mensual (${c.pct(tipoTotal)})`, formula: `${c.m(fila.base_minima)} × ${c.pct(tipoTotal)}`, valor: c.m(cuota) });
		notas.push(`El tipo del ${c.pct(tipoTotal)} incluye contingencias comunes, profesionales, cese de actividad, formación profesional y el MEI. Puedes elegir una base mayor que la mínima de tu tramo.`);
		notas.push('La cuota se regulariza al año siguiente con los rendimientos reales declarados a Hacienda.');
		return {
			principal: { etiqueta: 'Cuota mensual de autónomos', valor: c.m(cuota) },
			resumen: [
				{ etiqueta: 'Tramo', valor: fila.tramo },
				{ etiqueta: 'Base mínima', valor: c.m(fila.base_minima) },
				{ etiqueta: 'Cuota anual', valor: c.m(cuota * MESES_ANIO) },
			],
			pasos,
			notas,
		};
	},

	es_hipoteca(c, v) {
		const pasos: Paso[] = [];
		const notas: string[] = [];
		const capital = num(v.importe_hipoteca);
		const anios = num(v.plazo_anios);
		const variable = v.tipo_interes === 'variable';
		const tin = variable ? (num(v.euribor) + num(v.diferencial)) / 100 : num(v.interes_fijo) / 100;
		pasos.push({
			concepto: 'Tipo de interés nominal (TIN)',
			formula: variable ? `Euríbor ${c.f(num(v.euribor))}% + diferencial ${c.f(num(v.diferencial))}%` : 'Tipo fijo',
			valor: c.pct(tin),
		});
		const n = anios * MESES_ANIO;
		const r = tin / MESES_ANIO;
		pasos.push({ concepto: 'Número de cuotas', formula: `${c.f(anios)} años × ${MESES_ANIO}`, valor: c.f(n) });
		const cuota = n <= 0 ? 0 : r === 0 ? capital / n : (capital * r) / (1 - Math.pow(1 + r, -n));
		pasos.push({ concepto: 'Cuota mensual (sistema francés)', formula: `${c.m(capital)} × i ÷ (1 − (1 + i)^−${c.f(n)}), con i = ${c.pct(tin)} ÷ ${MESES_ANIO}`, valor: c.m(cuota) });
		const total = cuota * n;
		const intereses = total - capital;
		pasos.push({ concepto: 'Total de intereses', formula: `${c.m(cuota)} × ${c.f(n)} − ${c.m(capital)}`, valor: c.m(intereses) });
		pasos.push({ concepto: 'Coste total del préstamo', formula: `${c.m(capital)} + ${c.m(intereses)}`, valor: c.m(total) });
		if (variable) notas.push('En una hipoteca variable la cuota se recalcula en cada revisión (normalmente cada 6 o 12 meses) con el Euríbor de ese momento. Introduce el último Euríbor publicado por el Banco de España.');
		notas.push('El coste total no incluye comisiones, seguros vinculados, tasación ni gastos de compraventa (ITP o IVA, notaría, registro).');
		return {
			principal: { etiqueta: 'Cuota mensual', valor: c.m(cuota) },
			resumen: [
				{ etiqueta: 'Total de intereses', valor: c.m(intereses) },
				{ etiqueta: 'Coste total', valor: c.m(total) },
			],
			pasos,
			notas,
		};
	},
};

// ───────────── Auxiliares de España ─────────────

function tasaSsTrabajadorEs(c: Ctx): number {
	return Object.values(c.p.ss_trabajador as Record<string, number>).reduce((s, t) => s + t, 0);
}

/** Cotizaciones anuales del trabajador, con la base máxima como tope. */
function cotizacionesEs(c: Ctx, bruto: number, pasos: Paso[], notas: string[]): number {
	const tasa = tasaSsTrabajadorEs(c);
	const tope = Number(c.p[`base_maxima_cotizacion_mensual_${c.meta.anio_fiscal}`]) * MESES_ANIO;
	const base = Math.min(bruto, tope);
	if (bruto > tope) notas.push(`Tu salario supera la base máxima de cotización (${c.m(tope)} al año): cotizas solo hasta ese tope, más la cotización adicional de solidaridad, que no se incluye aquí.`);
	const s = c.p.ss_trabajador;
	const ss = base * tasa;
	pasos.push({
		concepto: `Seguridad Social del trabajador (${c.pct(tasa)})`,
		formula: `${c.m(base)} × (${c.pct(s.contingencias_comunes)} CC + ${c.pct(s.desempleo)} desempleo + ${c.pct(s.formacion_profesional)} FP + ${c.pct(s.mei)} MEI)`,
		valor: `− ${c.m(ss)}`,
	});
	return ss;
}

function escalaIrpfEs(c: Ctx, base: number): number {
	const escala = c.p.irpf_escala_general as { hasta: number | null; tasa: number }[];
	let cuota = 0;
	let desde = 0;
	for (const t of escala) {
		const hasta = t.hasta ?? Infinity;
		if (base > desde) cuota += (Math.min(base, hasta) - desde) * t.tasa;
		desde = hasta;
	}
	return cuota;
}

/** Retención anual de IRPF estimada con el procedimiento general (artículos 80-86 RIRPF). */
function retencionIrpfEs(c: Ctx, bruto: number, ss: number, hijos: number, pasos: Paso[], notas: string[]) {
	const smiAnual = Number(c.p[`smi_anual_${c.meta.anio_fiscal}`]);
	if (bruto <= smiAnual) {
		pasos.push({ concepto: 'Retención de IRPF', formula: `Salario igual o inferior al SMI (${c.m(smiAnual)})`, valor: c.m(0) });
		notas.push('Quien cobra el salario mínimo interprofesional no paga IRPF.');
		return { importe: 0, tipo: 0 };
	}
	const rn = bruto - ss;
	const r = c.p.irpf_reduccion_rendimientos_trabajo;
	const reduccion =
		rn <= r.umbral_1 ? r.importe_maximo
		: rn <= r.umbral_2 ? r.importe_maximo - r.pendiente_1 * (rn - r.umbral_1)
		: rn <= r.umbral_3 ? r.importe_2 - r.pendiente_2 * (rn - r.umbral_2)
		: 0;
	pasos.push({ concepto: 'Rendimiento neto del trabajo', formula: `${c.m(bruto)} − ${c.m(ss)}`, valor: c.m(rn) });
	const base = Math.max(0, rn - reduccion - c.p.irpf_otros_gastos_deducibles);
	pasos.push({
		concepto: 'Base para calcular la retención',
		formula: `${c.m(rn)} − ${c.m(reduccion)} reducción por rendimientos del trabajo − ${c.m(c.p.irpf_otros_gastos_deducibles)} otros gastos`,
		valor: c.m(base),
	});
	const desc = c.p.irpf_minimo_descendientes as number[];
	let minimoHijos = 0;
	for (let i = 0; i < hijos; i++) minimoHijos += desc[Math.min(i, desc.length - 1)];
	const minimo = c.p.irpf_minimo_personal + minimoHijos;
	pasos.push({
		concepto: 'Mínimo personal y familiar',
		formula: hijos ? `${c.m(c.p.irpf_minimo_personal)} + ${c.m(minimoHijos)} por ${hijos} hijo(s)` : 'Mínimo personal',
		valor: c.m(minimo),
	});
	const cuotaBase = escalaIrpfEs(c, base);
	const cuotaMinimo = escalaIrpfEs(c, Math.min(minimo, base));
	const cuota = Math.max(0, cuotaBase - cuotaMinimo);
	pasos.push({ concepto: 'Cuota de retención', formula: `Escala(${c.m(base)}) − Escala(${c.m(Math.min(minimo, base))}) = ${c.m(cuotaBase)} − ${c.m(cuotaMinimo)}`, valor: c.m(cuota) });
	const tipo = Math.round((cuota / bruto) * 10000) / 10000;
	const importe = bruto * tipo;
	pasos.push({ concepto: `Retención de IRPF (tipo ${c.pct(tipo)})`, formula: `${c.m(bruto)} × ${c.pct(tipo)}`, valor: `− ${c.m(importe)}` });
	return { importe, tipo };
}

// ───────────── Auxiliares de México ─────────────

function datosMx(c: Ctx) {
	const anio = c.meta.anio_fiscal;
	return {
		umaDiaria: Number(c.p[`uma_diaria_${anio}`]),
		umaMensual: Number(c.p[`uma_mensual_${anio}`]),
		salarioMinimo: Number(c.p[`salario_minimo_general_${anio}`]),
	};
}

function salarioDiarioMx(c: Ctx, sueldoMensual: number, pasos: Paso[]) {
	const sd = sueldoMensual / c.p.dias_mes_salario;
	pasos.push({ concepto: 'Salario diario', formula: `${c.m(sueldoMensual)} ÷ ${c.p.dias_mes_salario} días`, valor: c.m(sd) });
	return sd;
}

/** Días de vacaciones según la tabla de la LFT (reforma 2023). */
function diasVacacionesMx(c: Ctx, anios: number): number {
	const tabla = c.p.tabla_vacaciones_lft as { anios_hasta: number; dias: number }[];
	const fila = tabla.find((t) => anios <= t.anios_hasta);
	if (fila) return fila.dias;
	const ultima = tabla[tabla.length - 1];
	const bloques = Math.ceil((anios - ultima.anios_hasta) / c.p.vacaciones_anios_por_incremento);
	return ultima.dias + bloques * c.p.vacaciones_incremento_dias;
}

/** ISR mensual con la tarifa del artículo 96 LISR (antes de subsidio). */
function isrMensualMx(c: Ctx, base: number, pasos?: Paso[]): number {
	const tarifa = c.p.isr_tarifa_mensual as { limite_inferior: number; cuota_fija: number; tasa: number }[];
	if (base <= 0) return 0;
	const fila = [...tarifa].reverse().find((t) => base >= t.limite_inferior) ?? tarifa[0];
	const excedente = base - fila.limite_inferior;
	const isr = fila.cuota_fija + excedente * fila.tasa;
	pasos?.push({ concepto: 'Límite inferior del tramo', valor: c.m(fila.limite_inferior) });
	pasos?.push({
		concepto: `ISR según tarifa (${c.pct(fila.tasa)} sobre el excedente)`,
		formula: `${c.m(fila.cuota_fija)} + (${c.m(base)} − ${c.m(fila.limite_inferior)}) × ${c.pct(fila.tasa)}`,
		valor: c.m(isr),
	});
	return isr;
}

/** Salario base de la prima de antigüedad: entre 1 y 2 salarios mínimos (artículos 162 y 485 LFT). */
function basePrimaAntiguedadMx(c: Ctx, sd: number, mx: ReturnType<typeof datosMx>, pasos?: Paso[]) {
	const tope = mx.salarioMinimo * c.p.prima_antiguedad_tope_salarios_minimos;
	const base = Math.max(mx.salarioMinimo, Math.min(sd, tope));
	pasos?.push({
		concepto: `Salario base (tope ${c.p.prima_antiguedad_tope_salarios_minimos} salarios mínimos)`,
		formula: `mín(${c.m(sd)}, ${c.p.prima_antiguedad_tope_salarios_minimos} × ${c.m(mx.salarioMinimo)} = ${c.m(tope)})`,
		valor: c.m(base),
	});
	return base;
}

/** Cuota obrera IMSS estimada con el salario base de cotización (SBC) mínimo integrado. */
function cuotaObreraImssMx(c: Ctx, sueldo: number, mx: ReturnType<typeof datosMx>, pasos: Paso[], notas: string[]) {
	const sd = sueldo / c.p.dias_mes_salario;
	if (sd <= mx.salarioMinimo) {
		pasos.push({ concepto: 'Cuota obrera IMSS', formula: 'Salario mínimo: la cubre el patrón', valor: c.m(0) });
		notas.push('Cuando ganas el salario mínimo, el patrón paga tu cuota obrera del IMSS (artículo 36 LSS).');
		return 0;
	}
	const factor = 1 + (c.p.aguinaldo_dias_minimos + diasVacacionesMx(c, 1) * c.p.prima_vacacional_minima) / c.p.dias_anio;
	const sbc = Math.min(sd * factor, c.p.imss_tope_sbc_umas * mx.umaDiaria);
	pasos.push({ concepto: 'Salario base de cotización (SBC) diario', formula: `${c.m(sd)} × factor de integración ${c.f(factor, 4)}`, valor: c.m(sbc) });
	const t = c.p.imss_cuotas_obreras;
	const dias = c.p.dias_mes_salario;
	const excedente = Math.max(0, sbc - t.excedente_sobre_umas * mx.umaDiaria) * t.enfermedad_maternidad_excedente * dias;
	const porcentajeResto = t.prestaciones_dinero + t.gastos_medicos_pensionados + t.invalidez_vida + t.cesantia_vejez;
	const resto = sbc * porcentajeResto * dias;
	const total = excedente + resto;
	pasos.push({
		concepto: 'Cuota obrera IMSS',
		formula: `Excedente de ${t.excedente_sobre_umas} UMA × ${c.pct(t.enfermedad_maternidad_excedente)} + SBC × ${c.pct(porcentajeResto)}, por ${dias} días`,
		valor: `− ${c.m(total)}`,
	});
	notas.push('La cuota del IMSS es una estimación con el factor de integración mínimo de ley; tu recibo puede variar según tus prestaciones.');
	return total;
}

export function tiposSoportados(): string[] {
	return Object.keys(calculos);
}

export function calcular(
	tipo: string,
	valores: Valores,
	parametros: ParametrosGlobales,
	meta: MetaPais,
): ResultadoCalculo {
	const fn = calculos[tipo];
	if (!fn) {
		return {
			principal: { etiqueta: 'No disponible', valor: '—' },
			resumen: [],
			pasos: [],
			notas: [`El tipo de cálculo "${tipo}" aún no está implementado.`],
		};
	}
	return fn(crearCtx(parametros, meta), valores);
}
