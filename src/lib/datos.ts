import type { Calculadora, DatosPais, Pais } from './tipos';

/**
 * Carga automáticamente todos los archivos src/data/*.json.
 * Añadir un país o región nuevo = crear src/data/[codigo].json con la misma estructura.
 */
const archivos = import.meta.glob<DatosPais>('../data/*.json', { eager: true, import: 'default' });

/** Países primero (orden alfabético) y después las regiones como "Global". */
export const paises: Pais[] = Object.entries(archivos)
	.map(([ruta, datos]) => ({
		...datos,
		slug: ruta.split('/').pop()!.replace(/\.json$/, ''),
	}))
	.sort(
		(a, b) =>
			Number(esRegion(a)) - Number(esRegion(b)) || a.meta.pais.localeCompare(b.meta.pais, 'es'),
	);

export function esRegion(p: { meta: { tipo?: string } }): boolean {
	return p.meta.tipo === 'region';
}

/** Título de la sección: "Calculadoras Perú 2026" o el `titulo_seccion` definido en el JSON. */
export function tituloSeccion(p: Pais): string {
	return p.meta.titulo_seccion ?? `Calculadoras ${p.meta.pais} ${p.meta.anio_fiscal}`;
}

/**
 * Categorías del filtro de la portada (además de "Todas"): primero las de este orden base
 * y después cualquier categoría nueva que aparezca en los JSON.
 */
const ORDEN_CATEGORIAS = ['Laboral', 'Tributario', 'Finanzas', 'Matemáticas'];
export const CATEGORIAS: string[] = [
	...ORDEN_CATEGORIAS,
	...new Set(paises.flatMap((p) => p.calculadoras.map((c) => c.categoria))),
].filter((c, i, todas) => todas.indexOf(c) === i);

export function obtenerPais(slug: string): Pais | undefined {
	return paises.find((p) => p.slug === slug);
}

export function urlCalculadora(pais: Pais, calc: Calculadora): string {
	return `/${pais.slug}/${calc.slug}/`;
}

export function urlPais(pais: Pais): string {
	return `/${pais.slug}/`;
}

/** Elige `cantidad` calculadoras relacionadas: primero de la misma categoría, luego el resto. */
export function calculadorasRelacionadas(pais: Pais, actual: Calculadora, cantidad = 4): Calculadora[] {
	const otras = pais.calculadoras.filter((c) => c.slug !== actual.slug);
	const misma = otras.filter((c) => c.categoria === actual.categoria);
	const resto = otras.filter((c) => c.categoria !== actual.categoria);
	return [...misma, ...resto].slice(0, cantidad);
}

export function etiquetaOpcion(pais: Pais, opcion: string): string {
	return pais.etiquetas_opciones?.[opcion] ?? opcion.replace(/_/g, ' ');
}
