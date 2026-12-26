/**
 * Agenda del agente — reglas PURAS (sin base) para que el agente no duplique ni mueva citas de más. Las aplican
 * `createSessionBooking` (D6) y `rescheduleForAgent` en `src/server/agenda/service.ts`; las pruebas las fijan aquí.
 */

/** D3 — Cuántas veces puede mover el AGENTE una misma cita; a la tercera, handoff. */
export const MAX_REPROGRAMACIONES_AGENTE = 2;

/** La cita de un contacto tal cual sale de la base (lo mínimo que estas reglas miran). */
export type CitaDelContacto = {
  id: string;
  kind: "session" | "block";
  status: "agendada" | "realizada" | "cancelada" | "no_show" | "pendiente_pago";
  isTest: boolean;
  scheduledAt: Date;
};

/**
 * D2 — Las citas que cuentan como «ya tiene una»: de ESE contacto, `session`, `agendada`, desde ahora en adelante y
 * del mismo mundo (una cita de prueba solo choca con otras de prueba). NO cuentan las ya empezadas sin cerrar ni las
 * canceladas, realizadas o con no-show. Ordenadas de la más próxima a la más lejana.
 */
export function citasVigentesDelContacto(citas: readonly CitaDelContacto[], now: Date, isTest: boolean): CitaDelContacto[] {
  return citas
    .filter((c) => c.kind === "session" && c.status === "agendada" && c.isTest === isTest && c.scheduledAt.getTime() >= now.getTime())
    .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
}

export type VeredictoDuplicado =
  | { tipo: "libre" }
  /** Pide el mismo instante en que ya tiene cita: es un reintento, no una cita nueva (idempotente). */
  | { tipo: "mismo_instante"; cita: CitaDelContacto }
  /** Ya tiene otra cita vigente: no se agenda una segunda. */
  | { tipo: "otra_cita"; cita: CitaDelContacto };

/** D6 (duplicados) — ¿se puede agendar `startUtc` a este contacto? Recibe sus citas (cualquiera: ya filtra). */
export function decidirDuplicado(
  citas: readonly CitaDelContacto[],
  startUtc: string,
  now: Date,
  isTest: boolean
): VeredictoDuplicado {
  const vigentes = citasVigentesDelContacto(citas, now, isTest);
  const pedido = Date.parse(startUtc);
  const igual = vigentes.find((c) => c.scheduledAt.getTime() === pedido);
  if (igual) return { tipo: "mismo_instante", cita: igual };
  const primera = vigentes[0];
  return primera ? { tipo: "otra_cita", cita: primera } : { tipo: "libre" };
}

export type VeredictoReprogramar =
  | { tipo: "ok"; cita: CitaDelContacto }
  /** No tiene una cita vigente que mover. */
  | { tipo: "sin_cita" }
  /** D6 — Dos o más vigentes: el agente no elige cuál mover, lo decide una persona. */
  | { tipo: "ambigua" }
  /** D3 — Ya la movió el agente `MAX_REPROGRAMACIONES_AGENTE` veces. */
  | { tipo: "limite"; cita: CitaDelContacto };

/** ¿Qué cita puede mover el agente? Exactamente una vigente y sin haber agotado su tope de reprogramaciones. */
export function decidirReprogramar(
  citas: readonly (CitaDelContacto & { agentReschedules: number })[],
  now: Date,
  isTest: boolean
): VeredictoReprogramar {
  const vigentes = citasVigentesDelContacto(citas, now, isTest) as (CitaDelContacto & { agentReschedules: number })[];
  if (vigentes.length === 0) return { tipo: "sin_cita" };
  if (vigentes.length > 1) return { tipo: "ambigua" };
  const cita = vigentes[0]!;
  if (cita.agentReschedules >= MAX_REPROGRAMACIONES_AGENTE) return { tipo: "limite", cita };
  return { tipo: "ok", cita };
}

/**
 * D7 — ¿la oferta se calculó para OTRO servicio u oferta que el que ahora se quiere reservar? Solo se compara cuando
 * quien reserva nombró uno (`pedido`); lo que la oferta no guardó (franja estándar) cuenta como «sin servicio».
 */
export function ofertaDeOtroObjetivo(
  ofrecida: { serviceId?: string | null; comboId?: string | null } | null,
  pedido: { serviceId?: string | null; comboId?: string | null }
): boolean {
  if (!pedido.serviceId && !pedido.comboId) return false;
  return (ofrecida?.serviceId ?? null) !== (pedido.serviceId ?? null) || (ofrecida?.comboId ?? null) !== (pedido.comboId ?? null);
}

/**
 * Reprogramar: ¿la oferta sirve para ESTA cita? Mismo servicio u oferta y, si la oferta guardó duración, la misma.
 * (La reprogramación vuelve a validar el hueco con la duración real de la cita; esto evita aceptar a ciegas una
 * oferta calculada para otra cosa.)
 */
export function ofertaSirveParaCita(
  ofrecida: { serviceId?: string | null; comboId?: string | null; durationMinutes?: number | null } | null,
  cita: { serviceId: string | null; comboId: string | null; durationMinutes: number }
): boolean {
  if (!ofrecida) return true;
  if ((ofrecida.serviceId ?? null) !== (cita.serviceId ?? null)) return false;
  if ((ofrecida.comboId ?? null) !== (cita.comboId ?? null)) return false;
  return ofrecida.durationMinutes == null || ofrecida.durationMinutes === cita.durationMinutes;
}
