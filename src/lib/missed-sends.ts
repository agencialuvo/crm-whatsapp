import { chatlessReadiness, firstSendFitsWindow, type SendPlan } from "@/lib/automation-reach";

/**
 * Automatizaciones — «Envíos pendientes»: los mensajes que una automatización NO entregó (un saludo de cumpleaños que
 * no salió, un rescate o un Combo Fresh que falló) y que el dueño puede mandar A MANO con «Enviar ahora».
 *
 * Nada se reenvía solo. Estas reglas puras deciden si un pendiente se puede enviar HOY y por qué no:
 * - El saludo de cumpleaños (el del día y el previo) solo el mismo día que tocaba: nunca fuera de fecha.
 * - El rescate, solo dentro de la ventana de cierre del mismo mes.
 * - Un flujo de anuncio (Combo Fresh) solo si TODO lo que envía son plantillas aprobadas.
 * - Sin chat: la opción «También a clientes sin chat» del flujo encendida, el consentimiento registrado, un número y
 *   solo plantillas aprobadas. Con chat y texto libre, la ventana de 24 h tiene que seguir abierta.
 * - Nunca a quien se dio de baja, nunca con una variable vacía y nunca dos veces (cada pendiente se envía una vez).
 */

export const MISSED_KINDS = ["greeting", "rescue", "ad"] as const;
export type MissedKind = (typeof MISSED_KINDS)[number];

export const MISSED_KIND_LABEL: Record<MissedKind, string> = {
  greeting: "Saludo de cumpleaños",
  rescue: "Rescate de cumpleaños",
  ad: "Mensaje por anuncio",
};

export const MISSED_BLOCKS = [
  "already_sent",
  "flow_inactive",
  "opted_out",
  "out_of_date",
  "outside_window",
  "not_needed",
  "missing_variable",
  "needs_template",
  "window_closed",
  "chatless_off",
  "no_phone",
  "no_consent",
] as const;
export type MissedBlock = (typeof MISSED_BLOCKS)[number];

export const MISSED_BLOCK_TEXT: Record<MissedBlock, string> = {
  already_sent: "Ya se envió desde esta lista.",
  flow_inactive: "El flujo está apagado: enciéndelo para enviar.",
  opted_out: "El cliente pidió no recibir mensajes automáticos.",
  out_of_date: "Fuera de fecha: el saludo solo se envía el día que tocaba.",
  outside_window: "El rescate solo se envía en los últimos días del mes.",
  not_needed: "Ya no hace falta: tiene cita, ya aprovechó el beneficio o se atendió hace poco.",
  missing_variable: "Una variable de la plantilla quedaría vacía: complétala en el paso del flujo.",
  needs_template: "Solo se puede enviar con plantillas aprobadas, y este flujo envía texto libre, adjuntos o una plantilla sin aprobar.",
  window_closed: "Pasaron más de 24 h desde su último mensaje y el flujo empieza con texto libre.",
  chatless_off: "No tiene chat: activa «También a clientes sin chat» en el flujo.",
  no_phone: "No tiene un número de WhatsApp en su ficha.",
  no_consent: "No tiene chat ni registrado que aceptó recibir WhatsApp.",
};

export type MissedCheck = {
  kind: MissedKind;
  /** Hoy en la zona del negocio (AAAA-MM-DD). */
  today: string;
  /** El día en que el saludo debía salir (solo `greeting`). */
  sendDate?: string | null;
  /** ¿Hoy está en la ventana de cierre del mismo mes del rescate? (solo `rescue`). */
  rescueOpen?: boolean;
  /** El rescate ya no aplica (tiene cita, aprovechó o se atendió hace poco). */
  rescueNotNeeded?: boolean;
  alreadySent: boolean;
  flowActive: boolean;
  optedOut: boolean;
  hasChat: boolean;
  canOpenChat: boolean;
  consented: boolean;
  /** El flujo tiene «También a clientes sin chat» encendida. */
  reachWithoutChat: boolean;
  plan: SendPlan;
  lastInboundAt: Date | null;
  now: Date;
  /** Cuántos valores de plantilla quedarían vacíos con los datos de este cliente. */
  variableGaps: number;
};

export type MissedDecision = { ok: true; openChat: boolean } | { ok: false; block: MissedBlock };

export function decideMissedSend(c: MissedCheck): MissedDecision {
  if (c.alreadySent) return { ok: false, block: "already_sent" };
  if (c.optedOut) return { ok: false, block: "opted_out" };
  if (c.kind === "greeting" && c.sendDate !== c.today) return { ok: false, block: "out_of_date" };
  if (c.kind === "rescue" && !c.rescueOpen) return { ok: false, block: "outside_window" };
  if (c.kind === "rescue" && c.rescueNotNeeded) return { ok: false, block: "not_needed" };
  if (!c.flowActive) return { ok: false, block: "flow_inactive" };
  if (c.variableGaps > 0) return { ok: false, block: "missing_variable" };
  const onlyTemplates = chatlessReadiness(c.plan).ok;
  // Combo Fresh y cualquier flujo de anuncio: a mano, solo plantillas aprobadas (el cliente ya no está esperando respuesta).
  if (c.kind === "ad" && !onlyTemplates) return { ok: false, block: "needs_template" };
  if (c.hasChat) {
    if (onlyTemplates || firstSendFitsWindow(c.plan, c.lastInboundAt, c.now)) return { ok: true, openChat: false };
    return { ok: false, block: "window_closed" };
  }
  if (!c.reachWithoutChat) return { ok: false, block: "chatless_off" };
  if (!c.canOpenChat) return { ok: false, block: "no_phone" };
  if (!c.consented) return { ok: false, block: "no_consent" };
  if (!onlyTemplates) return { ok: false, block: "needs_template" };
  return { ok: true, openChat: true };
}

/** Identificador estable de un pendiente: tipo, flujo, cliente y la llave del disparo original. */
export function missedItemId(kind: MissedKind, flowId: string, contactId: string, key: string): string {
  return [kind, flowId, contactId, key].join("|");
}

export function parseMissedItemId(id: string): { kind: MissedKind; flowId: string; contactId: string; key: string } | null {
  const [kind, flowId, contactId, ...rest] = id.split("|");
  if (!kind || !flowId || !contactId || rest.length === 0) return null;
  if (!(MISSED_KINDS as readonly string[]).includes(kind)) return null;
  return { kind: kind as MissedKind, flowId, contactId, key: rest.join("|") };
}

/** La llave del reenvío: distinta de la original (que ya tiene su ejecución fallida) y única por pendiente. */
export const resendDedupeKey = (originalKey: string) => `${originalKey}:reenvio`;

/** Lo que ve la pantalla de cada pendiente. */
export type MissedSendDto = {
  id: string;
  kind: MissedKind;
  flowId: string;
  flowName: string;
  contactId: string;
  contactName: string;
  phone: string | null;
  /** Por qué no salió (en palabras). */
  reason: string;
  /** Qué hacer para que salga. */
  action: string | null;
  /** El día que debía salir (saludo) o en que falló. */
  date: string | null;
  /** Qué saldrá: el nombre de la primera plantilla, o «Texto libre». */
  willSend: string;
  /** Si se le abrirá el chat (cliente sin chat, con consentimiento). */
  opensChat: boolean;
  /** `null` = se puede enviar ahora. */
  block: MissedBlock | null;
  blockText: string | null;
};

export const MISSED_MAX_PER_SEND = 50;
