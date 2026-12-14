/**
 * Datos generales del sitio (marca, contacto y datos legales).
 * ANTES DE PUBLICAR: reemplaza el titular, el correo y el dominio (astro.config.mjs) por los reales.
 */
export const SITIO = {
	nombre: 'Fábrica de Calculadoras',
	descripcion:
		'Calculadoras laborales, tributarias y financieras gratuitas para Latinoamérica, actualizadas con los valores oficiales de cada país.',
	/** Persona o empresa responsable del sitio (aparece en el Aviso Legal y la Política de Privacidad). */
	titular: 'Fábrica de Calculadoras',
	/** Correo de soporte y de ejercicio de derechos de privacidad. */
	correoSoporte: 'soporte@ejemplo-calculadoras.com',
	/** Fecha de la última actualización de los textos legales (formato AAAA-MM-DD). */
	legalActualizado: '2026-12-13',
};

export function fechaLarga(iso: string): string {
	return new Intl.DateTimeFormat('es', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
		new Date(iso),
	);
}
