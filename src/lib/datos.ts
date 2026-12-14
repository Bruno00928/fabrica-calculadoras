import type { Calculadora, DatosPais, Pais } from './tipos';

/**
 * Carga automáticamente todos los archivos src/data/*.json.
 * Añadir un país nuevo = crear src/data/[pais].json con la misma estructura.
 */
const archivos = import.meta.glob<DatosPais>('../data/*.json', { eager: true, import: 'default' });

export const paises: Pais[] = Object.entries(archivos)
	.map(([ruta, datos]) => ({
		...datos,
		slug: ruta.split('/').pop()!.replace(/\.json$/, ''),
	}))
	.sort((a, b) => a.meta.pais.localeCompare(b.meta.pais, 'es'));

/** Categorías fijas del filtro de la portada (además de "Todas"). */
export const CATEGORIAS = ['Laboral', 'Tributario', 'Finanzas'] as const;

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
