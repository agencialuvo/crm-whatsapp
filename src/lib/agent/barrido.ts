/**
 * A5 — Reglas PURAS del barrido durable de turnos pendientes (`tickAgent`) y del tope de respuestas por hora (D5).
 *
 * El turno del agente vive en memoria (`scheduleAgentTurn`): un reinicio entre el mensaje del cliente y el turno lo
 * pierde. El barrido recoge a quien quedó sin contestar, con reglas que lo hacen inofensivo: nunca contesta algo
 * viejo, nunca pisa un turno en curso ni a una persona, y nunca repite un entrante que el agente ya dio por atendido.
 */

/** Cada cuánto corre el barrido. */
export const BARRIDO_INTERVALO_MS = 60_000;
/** Decisión D2/D3: más viejo que esto ya no se rescata (se queda para una persona; sin traspaso ni aviso). */
export const BARRIDO_ANTIGUEDAD_MAX_MS = 2 * 60 * 60_000;
/** Que el turno no cruce el cierre de la ventana de servicio a mitad de camino. */
export const BARRIDO_MARGEN_VENTANA_MS = 10 * 60_000;
/** Decisión D4: conversaciones que se agendan como máximo por pasada (la primera tras un despliegue incluida). */
export const BARRIDO_TOPE_POR_PASADA = 20;
/** Veces que el barrido agenda el MISMO entrante: si el turno falla una y otra vez, no se insiste sin fin. */
export const BARRIDO_MAX_INTENTOS = 3;

/** Piso de la antigüedad mínima: un turno normal tarda la espera de agrupado + lo que piensa el modelo. */
const ANTIGUEDAD_MIN_BASE_MS = 60_000;
const ANTIGUEDAD_MIN_HOLGURA_MS = 120_000;

/** Cuánto debe llevar sin contestar un entrante para que el barrido lo tome: max(agrupado, 60 s) + 120 s. */
export function antiguedadMinimaMs(coalesceMs: number): number {
  return Math.max(coalesceMs, ANTIGUEDAD_MIN_BASE_MS) + ANTIGUEDAD_MIN_HOLGURA_MS;
}

export type MotivoNoPendiente =
  | "prueba"
  | "ia_apagada"
  | "traspasada"
  | "sin_entrante"
  | "muy_reciente"
  | "muy_viejo"
  | "ventana_cerrada"
  | "ya_atendido"
  | "turno_en_curso"
  | "demasiados_intentos";

/**
 * ¿Esta conversación está pendiente? `null` = sí; si no, el primer motivo. La consulta SQL ya filtra casi todo; esto
 * es la autoridad (y lo que se prueba): lo que dependa del reloj, del canal o de la memoria vive aquí.
 */
export function motivoNoPendiente(c: {
  isTest: boolean;
  aiEnabled: boolean;
  handoffAt: Date | null;
  lastInboundAt: Date | null;
  lastInboundId: string | null;
  attendedInboundId: string | null;
  /** Ventana de servicio del canal (Infinity si no tiene). */
  windowMs: number;
  coalesceMs: number;
  now: Date;
  turnoEnCurso: boolean;
  /** Veces que el barrido ya agendó este mismo entrante. */
  intentos: number;
}): MotivoNoPendiente | null {
  if (c.isTest) return "prueba";
  if (!c.aiEnabled) return "ia_apagada";
  if (c.handoffAt) return "traspasada";
  if (!c.lastInboundAt || !c.lastInboundId) return "sin_entrante";
  const edad = c.now.getTime() - c.lastInboundAt.getTime();
  if (edad < antiguedadMinimaMs(c.coalesceMs)) return "muy_reciente";
  if (edad > BARRIDO_ANTIGUEDAD_MAX_MS) return "muy_viejo";
  if (edad > c.windowMs - BARRIDO_MARGEN_VENTANA_MS) return "ventana_cerrada";
  if (c.attendedInboundId === c.lastInboundId) return "ya_atendido";
  if (c.turnoEnCurso) return "turno_en_curso";
  if (c.intentos >= BARRIDO_MAX_INTENTOS) return "demasiados_intentos";
  return null;
}

/** D5 — ¿Ya se llegó al tope de mensajes de la IA en la última hora? `0` (o negativo) = sin tope. */
export function superaTopeHorario(enviadosEnLaHora: number, tope: number): boolean {
  return tope > 0 && enviadosEnLaHora >= tope;
}

/** Hora hacia atrás que cuenta para el tope. */
export const TOPE_HORARIO_VENTANA_MS = 60 * 60_000;
