/**
 * A3 — ¿Este saliente lo escribió una PERSONA?
 *
 * Una automatización (saludo por anuncio, cumpleaños, recordatorio) sale con `aiGenerated = false`, igual que lo
 * que escribe un operador, pero NO es alguien atendiendo al cliente: no debe cancelar el turno del agente ni
 * hacerlo pasar por «ya contestó una persona». La marca es `origin = "automation"`.
 *
 * Persona = operador de la Bandeja, eco del teléfono (`manual`) y plantilla enviada a mano (`template`).
 * Un `origin` ausente (filas viejas, mocks) cuenta como persona: es el comportamiento de siempre.
 *
 * Pura. La misma definición en SQL es `ne(message.origin, ORIGEN_AUTOMATICO)` (turn-guard.ts).
 */
export const ORIGEN_AUTOMATICO = "automation";

export function esRespuestaDePersona(m: {
  direction: "in" | "out";
  aiGenerated: boolean;
  origin?: string | null;
}): boolean {
  return m.direction === "out" && !m.aiGenerated && m.origin !== ORIGEN_AUTOMATICO;
}
