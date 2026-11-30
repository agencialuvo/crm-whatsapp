/**
 * El contenedor de contenido de TODAS las pantallas del sistema, tomado del Panel del negocio: centrado y con
 * el mismo ancho máximo, para que ningún módulo se vea más ancho, más angosto o pegado a los bordes. El margen
 * lateral lo pone el marco de la pantalla (`NegocioPage`: `p-4 sm:p-6`); esto solo fija ancho y centrado.
 *
 * Quedan fuera, a propósito, los espacios de trabajo que usan todo el ancho: Bandeja (lista + chat),
 * Pipeline (tablero de columnas), Agente, Laboratorio y el formato de Ajustes.
 *
 *   <div className={`${PAGE_CONTAINER} space-y-5`}>…</div>
 */
export const PAGE_CONTAINER = "mx-auto w-full max-w-6xl";

/**
 * Para vistas a pantalla completa que ya traen su propio margen interno `px-4 sm:px-6` en cada fila (barra,
 * avisos, grilla), como el calendario general de Citas: el ancho de `PAGE_CONTAINER` (72rem) MÁS ese margen a
 * cada lado (2 × 1.5rem). Así su contenido cae en las mismas líneas que el del Panel.
 */
export const PAGE_CONTAINER_PADDED = "mx-auto w-full max-w-[75rem]";
