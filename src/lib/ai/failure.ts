/**
 * A1 — ¿Este fallo del proveedor de IA se arregla solo con esperar?
 *
 * Pura y sin importar nada del adaptador (se reconoce el error por su forma). Es una LISTA PERMITIDA: solo lo que
 * se conoce como pasajero es `transient: true`; cualquier cosa no listada cuenta como NO transitoria, que es el
 * comportamiento de siempre (traspasar). Así un error nuevo o raro nunca dispara reintentos a ciegas.
 *
 * | causa                                                | transient |
 * | HTTP 408, 425, 429 y 5xx                              | sí        |
 * | tiempo agotado (AbortError) y error de red (TypeError)| sí        |
 * | respuesta del proveedor sin contenido                 | sí        |
 * | otros 4xx, 401/402 (la credencial se pausa), URL      | no        |
 * |   rechazada por la guarda SSRF, cualquier otro error  |           |
 */

/** El proveedor contestó 200 pero sin texto: pasa durante una caída parcial y se arregla reintentando. */
export class ProviderEmptyResponseError extends Error {
  constructor() {
    super("respuesta del proveedor sin contenido");
    this.name = "ProviderEmptyResponseError";
  }
}

export type ProviderFailure = { transient: boolean; status?: number };

const TRANSIENT_STATUS = new Set([408, 425, 429]);

export function clasificarFalloDelProveedor(err: unknown): ProviderFailure {
  if (err && typeof err === "object") {
    const e = err as { name?: unknown; status?: unknown };
    if (e.name === "ProviderHttpError" && typeof e.status === "number") {
      const status = e.status;
      return { transient: TRANSIENT_STATUS.has(status) || (status >= 500 && status <= 599), status };
    }
    if (e.name === "AbortError" || e.name === "TimeoutError") return { transient: true };
    if (e.name === "ProviderEmptyResponseError") return { transient: true };
  }
  if (err instanceof TypeError) return { transient: true };
  return { transient: false };
}
