# Fábrica de Calculadoras — Reglas permanentes del proyecto

Stack: Astro + Tailwind CSS (vía `@tailwindcss/vite`), con generación estática (SSG, `output: 'static'` en `astro.config.mjs`).

## 1. Qué es esta plataforma

Esta es una **plataforma web multipaís de calculadoras SEO programáticas en español**.

- Todo el contenido visible (títulos, H1, descripciones, etiquetas, mensajes) se escribe en español.
- Las páginas se generan de forma programática a partir de los datos: no se crea a mano una página por calculadora.
- Todas las páginas se prerenderizan a HTML estático en `npm run build`. No se usa SSR ni adaptadores de servidor.

## 2. Un archivo de datos por país o categoría

- Cada país o categoría tiene su propio archivo de datos en `src/data/[pais].json`.
- El primero es `src/data/peru.json`. Los países nuevos siguen la misma estructura (por ejemplo, `src/data/mexico.json`, `src/data/colombia.json`).
- Estructura base de cada JSON:
  - `meta`: país, moneda, símbolo de moneda, año fiscal y versión.
  - `parametros_globales`: todos los valores legales, tributarios y numéricos del país (UIT, RMV, tasas, tramos, topes, etc.).
  - `calculadoras`: lista de calculadoras con `slug`, `categoria`, `titulo`, `h1`, `meta_description`, `tipo_calculo`, `inputs`, etc.
- Los datos son la fuente de verdad: para actualizar un valor legal o añadir una calculadora se edita el JSON, no los componentes.

## 3. Las fórmulas leen siempre de `parametros_globales`

- Todas las fórmulas matemáticas deben leer sus valores desde el bloque `parametros_globales` del JSON del país correspondiente.
- **Prohibido escribir constantes fijas dentro de los componentes** o de la lógica de cálculo: nada de `0.18`, `5500`, `1130`, `0.13`, tramos de impuestos o topes escritos a mano.
- Las funciones de cálculo reciben los parámetros como argumento (por ejemplo, `calcularCTS(inputs, parametros_globales)`) en lugar de importarlos o fijarlos dentro del componente.
- Si una fórmula necesita un valor que todavía no existe, se añade primero a `parametros_globales` en el JSON y luego se lee desde ahí.
- Lo único que puede ir fijo en el código son constantes matemáticas universales que no dependen del país ni del año (por ejemplo, 12 meses en un año o 100 para convertir porcentajes).

## Arquitectura

- `src/lib/datos.ts`: carga automáticamente todos los `src/data/*.json` (el slug del país es el nombre del archivo).
- `src/lib/calculos.ts`: una función por `tipo_calculo`. Cada una recibe `(valores, parametros_globales, meta)` y devuelve `{ principal, resumen, pasos, notas }`. Se usa en el servidor (resultado inicial) y en el navegador.
- `src/components/CalculadoraInteractiva.astro`: renderiza los `inputs` (number, boolean, select) y recalcula con cada cambio.
- Rutas: `/` (portada con buscador y filtros), `/[pais]/` y `/[pais]/[slug]/`.
- Las etiquetas visibles de las opciones de los `select` van en `etiquetas_opciones` del JSON del país.
- Para añadir un `tipo_calculo` nuevo: primero sus parámetros en `parametros_globales`, luego su función en `calculos.ts`.
- Regiones: un JSON con `meta.tipo: "region"` (como `src/data/global.json`) agrupa calculadoras universales que funcionan con cualquier moneda. Usa `meta.titulo_seccion` y `meta.descripcion_seccion` para sus textos y aparece después de los países.
- Las categorías del filtro salen de `ORDEN_CATEGORIAS` en `datos.ts` más cualquier categoría nueva que aparezca en los JSON.
- Verificación de tipos: `npx astro check` (además de `npm run build`).

## Parámetros de Perú y Global añadidos

- Perú, `quinta_retencion_calendario`: procedimiento de retención mensual de quinta categoría (artículo 40 del Reglamento). Para cada mes indica el `divisor` y hasta qué mes se restan las retenciones previas (`restar_retenciones_hasta`). `quinta_nombres_meses` da el nombre visible de cada mes.
- Perú: `beneficiosTruncos()` en `calculos.ts` reúne la CTS, la gratificación y las vacaciones truncas. Lo usan `liquidacion` y `renuncia_vs_despido`.
- Global: `bases_dias_anio` (año comercial de 360 días o natural de 365) para las tasas diarias.

## Parámetros de México (`src/data/mexico.json`)

- Los `tipo_calculo` de México llevan el prefijo `mx_` para no chocar con los de Perú (por ejemplo, `mx_liquidacion` frente a `liquidacion`).
- Los valores que cambian cada año llevan el año en el nombre: `uma_diaria_2026`, `uma_mensual_2026` y `salario_minimo_general_2026`. El motor los lee con `meta.anio_fiscal`, así que al cambiar de año se añaden las claves nuevas y se sube `anio_fiscal`.
- `isr_tarifa_mensual`: tarifa del artículo 96 de la LISR en pesos (`limite_inferior`, `cuota_fija`, `tasa`). La calcula el auxiliar `isrMensualMx`; no sirve el `impuestoProgresivo` de Perú, que trabaja con múltiplos de UIT.
- `subsidio_empleo`: porcentaje de la UMA mensual y tope de ingresos.
- `tabla_vacaciones_lft`: días de vacaciones por año de antigüedad. A partir del último tramo se suman `vacaciones_incremento_dias` cada `vacaciones_anios_por_incremento` años.
- `imss_cuotas_obreras` e `imss_tope_sbc_umas`: cuota obrera del IMSS estimada sobre el SBC con el factor de integración mínimo.
- RESICO personas físicas:
  - `resico_tabla_mensual`: tasa única según el ingreso del mes (artículo 113-E LISR). No funciona por tramos acumulativos.
  - `resico_retencion_personas_morales` (1,25 %) y `resico_limite_ingresos_anuales`.
- Exenciones expresadas en UMA: `aguinaldo_exento_umas` (30) y `prima_vacacional_exenta_umas` (15). Prima de antigüedad: 12 días por año, con el salario topado a `prima_antiguedad_tope_salarios_minimos`.

## Parámetros de España (`src/data/espana.json`)

- Los `tipo_calculo` de España llevan el prefijo `es_`.
- Formato: `meta.locale: "es-ES"` y `meta.simbolo_despues: true` hacen que los importes salgan como "1.234,56 €". El motor agrupa siempre los miles (`useGrouping: 'always'`), así que con `es-ES` también se agrupan los números de 4 cifras.
- Valores anuales con el año en el nombre: `smi_mensual_2026` (14 pagas), `smi_anual_2026`, `iprem_mensual_2026` y `base_maxima_cotizacion_mensual_2026`.
- `ss_trabajador`: tipos de cotización del trabajador (contingencias comunes, desempleo, formación profesional, MEI). La tasa total es la suma de todos.
- IRPF (retención estimada, auxiliar `retencionIrpfEs`):
  - `irpf_escala_general`: escala estatal + autonómica de referencia, con `hasta: null` en el último tramo.
  - Mínimos: `irpf_minimo_personal` e `irpf_minimo_descendientes`.
  - `irpf_otros_gastos_deducibles`.
  - `irpf_reduccion_rendimientos_trabajo`: umbrales y pendientes del artículo 20 de la LIRPF.
  - Los salarios iguales o inferiores a `smi_anual_<año>` no tienen retención.
- `despido_tipos`: días por año y tope en mensualidades de cada tipo de extinción (`null` = sin tope).
- `desempleo`: porcentajes (70 % y 60 %), topes en múltiplos del IPREM (los topes usan IPREM × 14 ÷ 12) y `escala_duracion`.
- `autonomos`: `tabla_tramos` (15 tramos con `hasta` y `base_minima`), `tipos` (su suma es el tipo total), deducción de gastos genéricos y tarifa plana.
- `iva_tipos` y `paga_extra_periodos_meses` son objetos indexados por la opción del `select`.

## SEO técnico

- `site` en `astro.config.mjs` define el dominio de las URL canónicas, del sitemap (`@astrojs/sitemap`) y de `robots.txt` (`src/pages/robots.txt.ts`).
- `trailingSlash: 'always'`: todos los enlaces internos deben terminar en `/`.
- `Layout.astro` genera el `<link rel="canonical">`. Las páginas de calculadora le pasan `canonicalPath` explícito.
- Marca, titular, correo de soporte y fecha de los textos legales: `src/lib/sitio.ts`.
