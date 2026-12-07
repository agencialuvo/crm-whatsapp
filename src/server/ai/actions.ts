import { z } from "zod";

/**
 * Acción tipada del agente: exactamente UNA por turno (FR-021).
 * El servidor valida cada acción contra sus allowlists (etapas de la org);
 * lo que no valida se degrada, nunca se ejecuta a ciegas.
 */
const baseActions = [
  z.object({ action: z.literal("none") }),
  z.object({ action: z.literal("reply"), text: z.string().min(1) }),
  z.object({
    action: z.literal("update_lead"),
    note: z.string().min(1),
    reply: z.string().optional(),
  }),
  z.object({
    action: z.literal("move_stage"),
    stage: z.string().min(1),
    reply: z.string().optional(),
  }),
  z.object({
    action: z.literal("handoff"),
    reason: z.string().optional(),
    farewell: z.string().optional(),
  }),
] as const;

/**
 * 015 — Las dos acciones de agenda. Solo se registran si esta instancia tiene
 * la bandera encendida: donde no hay agenda, el modelo ni siquiera puede
 * nombrarlas.
 *
 * `reply` es una introducción opcional, NO la lista de horarios: los horarios
 * los pega el motor con las etiquetas reales. Y `startUtc` tiene que ser
 * exactamente uno de los que el sistema ofreció — si no, el motor lo rechaza y
 * se re-ofrece.
 */
const agendaActions = [
  z.object({
    action: z.literal("offer_slots"),
    reply: z.string().optional(),
    /** Persona específica («con Ana»): el id que el prompt le dio. Sin él, cualquiera disponible. */
    staffId: z.string().min(1).optional(),
    /**
     * Etapa 2.2 — Qué servicio u oferta se agenda: la referencia corta que el prompt le dio (`s1`, `o2`). Con
     * ella los horarios se calculan con su duración REAL; una referencia que no existe se ignora.
     */
    itemId: z.string().min(1).optional(),
    /**
     * Agenda del agente — `true` = ofrecer horarios para MOVER la cita vigente del cliente (servicio u oferta y
     * duración salen de esa cita, no de `itemId`). Con dos o más citas vigentes, o una ya movida el máximo de veces,
     * el motor traspasa a una persona.
     */
    reschedule: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("book_slot"),
    startUtc: z.string().min(1),
    reply: z.string().optional(),
    staffId: z.string().min(1).optional(),
    /**
     * D7 — Qué servicio u oferta se agenda (la misma referencia corta de `offer_slots`). Si los horarios se
     * ofrecieron para otro, el motor NO reserva el objetivo viejo: re-ofrece con este.
     */
    itemId: z.string().min(1).optional(),
  }),
  z.object({
    action: z.literal("reschedule_booking"),
    /** Uno de los horarios ofrecidos con `offer_slots` + `reschedule: true`, copiado tal cual. */
    startUtc: z.string().min(1),
    reply: z.string().optional(),
  }),
] as const;

/**
 * Enviar fotos o videos de la galería de un servicio u oferta. El modelo solo dice QUÉ ítem (la referencia corta del
 * índice del catálogo) y cuántos (1 a 3); qué archivos salen lo decide el servidor (`sendGalleryMedia`). Solo se
 * registra en los turnos donde algún ítem del índice tiene galería que enviar.
 */
const mediaActions = [
  z.object({
    action: z.literal("send_media"),
    itemId: z.string().min(1),
    count: z.number().int().min(1).max(3).optional(),
    reply: z.string().optional(),
  }),
] as const;

export const AgentAction = z.discriminatedUnion("action", [
  ...baseActions,
  ...agendaActions,
  ...mediaActions,
]);

/** El esquema que se le exige al modelo en ESTE turno: lo que no está encendido, el modelo ni puede nombrarlo. */
export function agentActionSchema(agenda: boolean, media = false) {
  if (agenda && media) return AgentAction;
  if (agenda) return z.discriminatedUnion("action", [...baseActions, ...agendaActions]);
  if (media) return z.discriminatedUnion("action", [...baseActions, ...mediaActions]);
  return z.discriminatedUnion("action", [...baseActions]);
}

export type AgentActionType = z.infer<typeof AgentAction>;

/**
 * Resuelve el nombre de etapa devuelto por el modelo contra las etapas reales
 * de la organización (exacto → lower-case). Sin match: degradar a reply/none.
 */
export function resolveStage(
  requested: string,
  stages: { id: string; name: string }[]
): { id: string; name: string } | null {
  const exact = stages.find((s) => s.name === requested.trim());
  if (exact) return exact;
  const lower = requested.trim().toLowerCase();
  return stages.find((s) => s.name.toLowerCase() === lower) ?? null;
}

/** Degrada una acción que no se pudo ejecutar (FR-021 / contrato ai.md). */
export function degradeAction(action: AgentActionType): AgentActionType {
  if (
    action.action === "move_stage" ||
    action.action === "offer_slots" ||
    action.action === "book_slot" ||
    action.action === "reschedule_booking" ||
    action.action === "send_media"
  ) {
    return action.reply
      ? { action: "reply", text: action.reply }
      : { action: "none" };
  }
  return action;
}
