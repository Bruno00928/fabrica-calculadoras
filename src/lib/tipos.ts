export type TipoInput = 'number' | 'boolean' | 'select';

export interface InputCalculadora {
	id: string;
	label: string;
	type: TipoInput;
	default: number | boolean | string;
	min?: number;
	max?: number;
	options?: string[];
}

export interface FAQ {
	pregunta: string;
	respuesta: string;
}

export interface Calculadora {
	slug: string;
	categoria: string;
	titulo: string;
	h1: string;
	meta_description: string;
	tipo_calculo: string;
	inputs: InputCalculadora[];
	formula_texto: string;
	ejemplo: { escenario: string; resultado: string };
	faqs: FAQ[];
}

export interface MetaPais {
	/** Nombre visible del país o región (p. ej. "Perú", "Global"). */
	pais: string;
	/** Código del país o región; coincide con el nombre del archivo JSON. */
	codigo?: string;
	/** "pais" (por defecto) usa valores oficiales de un país; "region" agrupa calculadoras universales. */
	tipo?: 'pais' | 'region';
	/** Título de la sección (por defecto: "Calculadoras {pais} {anio_fiscal}"). */
	titulo_seccion?: string;
	/** Texto introductorio de la sección del país o región. */
	descripcion_seccion?: string;
	moneda: string;
	simbolo_moneda: string;
	/** true si el símbolo va detrás del importe (por ejemplo, "1.234,00 €"). */
	simbolo_despues?: boolean;
	anio_fiscal: number;
	locale?: string;
	bandera?: string;
	version?: string;
}

/** Bloque `parametros_globales`: cada país define sus propias claves. */
export type ParametrosGlobales = Record<string, any>;

export interface DatosPais {
	meta: MetaPais;
	parametros_globales: ParametrosGlobales;
	etiquetas_opciones?: Record<string, string>;
	calculadoras: Calculadora[];
}

export interface Pais extends DatosPais {
	/** Slug del país, tomado del nombre del archivo: src/data/[slug].json */
	slug: string;
}
