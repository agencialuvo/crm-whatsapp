/**
 * Reglas puras de la conexión SSE del cliente (`use-events.ts`).
 *
 * El servidor manda un `event: ping` cada 25 s. Un proxy puede dejar la conexión abierta sin entregar nada (el
 * navegador no lo nota: no hay `onerror`), y los comentarios `: ping` no son visibles desde JS. Por eso el cliente
 * cuenta su propia actividad y, si pasa demasiado en silencio, reconecta y hace catch-up.
 */

/** Silencio máximo tolerado: más de dos latidos perdidos (25 s cada uno) y un margen. */
export const SSE_SILENCIO_MAX_MS = 60_000;
/** Cada cuánto se revisa el silencio. */
export const SSE_REVISION_MS = 15_000;
/** Cuánto tiene que haber estado oculta la pestaña para que, al volver, se haga catch-up. */
export const SSE_OCULTA_MIN_MS = 5_000;

/** ¿La conexión lleva demasiado callada para fiarse de ella? Con la pestaña oculta el navegador frena los temporizadores: no se juzga. */
export function debeReconectarPorSilencio(
  ultimaActividad: number,
  ahora: number,
  oculta: boolean,
  limite = SSE_SILENCIO_MAX_MS
): boolean {
  if (oculta) return false;
  return ahora - ultimaActividad > limite;
}

/** Al volver a la pestaña: ¿estuvo oculta lo bastante como para haberse perdido eventos? */
export function debeHacerCatchUpAlVolver(ocultaDesde: number | null, ahora: number): boolean {
  return ocultaDesde !== null && ahora - ocultaDesde >= SSE_OCULTA_MIN_MS;
}
