/**
 * A1 — Qué hacer cuando el modelo no devolvió una respuesta. Pura: no toca la base ni el reloj.
 *
 * Antes cualquier fallo del proveedor traspasaba la conversación a una persona. Una caída del proveedor de IA
 * (429, 5xx, tiempo agotado) dejaba N conversaciones pausadas y N avisos. Ahora un fallo PASAJERO se reintenta
 * con espera creciente, y si se agotan los reintentos se traspasa con UN aviso agregado al equipo.
 *
 * `transient` ausente (proveedor desconocido, mocks, versiones viejas) y `false` conservan el traspaso de siempre.
 */

/** Esperas antes de cada reintento diferido: 20 s, 90 s y 5 min (máximo 3). */
export const ESPERAS_REINTENTO_MS: readonly number[] = [20_000, 90_000, 300_000];

export type DecisionFallo =
  /** `not_configured`: el turno se calla, sin traspaso ni aviso (lo ve el banner de Ajustes → IA). */
  | { accion: "silencio" }
  /** Pasajero: volver a intentar el MISMO turno dentro de `enMs`. */
  | { accion: "reintentar"; enMs: number }
  /** Traspasar. `agregado`: viene de reintentos agotados → sin aviso individual, con el aviso agregado. */
  | { accion: "traspasar"; agregado: boolean };

export function decidirFalloDelModelo(input: {
  error: "not_configured" | "provider_error" | "invalid_output";
  transient?: boolean;
  /** ¿Camino del coalesce (mensajes reales)? El Laboratorio no espera 7 minutos: traspasa al instante. */
  coalesce: boolean;
  /** Cuántos reintentos diferidos ya se hicieron para este turno. */
  fallosPrevios: number;
}): DecisionFallo {
  if (input.error === "not_configured") return { accion: "silencio" };
  if (input.error !== "provider_error" || input.transient !== true || !input.coalesce) {
    return { accion: "traspasar", agregado: false };
  }
  const espera = ESPERAS_REINTENTO_MS[Math.max(0, input.fallosPrevios)];
  if (espera === undefined) return { accion: "traspasar", agregado: true };
  return { accion: "reintentar", enMs: espera };
}
