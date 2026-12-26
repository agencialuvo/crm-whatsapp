import { OPEN_CHAT_KEY, chatlessReadiness, decideBirthdayReach, type SkipReason } from "@/lib/automation-reach";
import type { FlowTriggerType } from "@/lib/automation-schemas";
import type { FlowRef, TriggerStore } from "@/server/automation/trigger-store";

/**
 * Automatizaciones — el punto de entrada ÚNICO de eventos.
 *
 * Un evento del negocio (un lead nace, cambia de etapa, se agenda una cita…) se emite aquí: se buscan los flujos
 * activos de ese disparador, se filtran por sus ajustes, y por cada uno se arranca una ejecución
 * (`automation_run`) con su primer paso en la cola. La idempotencia la da la llave: el mismo evento, el mismo
 * contacto y el mismo flujo arrancan UNA sola vez.
 *
 * No consulta nada por su cuenta: el mundo entra por `TriggerStore`, así las reglas se prueban con dobles. Quien
 * lo llama decide si el evento aplica (apagado, cita de prueba…) y atrapa los errores: emitir nunca debe costar
 * la operación que lo originó.
 */

export type AutomationEvent = {
  organizationId: string;
  trigger: FlowTriggerType;
  contactId: string;
  /** Idempotencia: el mismo evento repetido arranca una sola vez por flujo. */
  dedupeKey: string;
  /** Disparadores de cita: la cita que origina la ejecución (viaja con ella). */
  bookingId?: string | null;
  /** Datos estables del arranque que viajan en el `run` (anuncio, servicio…). */
  context?: Record<string, unknown>;
  /** Cuándo debe correr el primer paso (por defecto, ahora). */
  scheduledFor?: Date;
  /** Acota qué flujos reaccionan (p. ej. `stage_changed` con su etapa). Sin él, todos los activos. */
  matches?: (flow: FlowRef) => boolean;
  /** La llave de idempotencia de un flujo concreto (047: por alcance en los flujos de conjunto/campaña). Por defecto, `dedupeKey`. */
  dedupeKeyFor?: (flow: FlowRef) => string;
  /** Otras llaves que cuentan como «ya lo recibió» para ese flujo (un anuncio y su campaña). */
  equivalentKeysFor?: (flow: FlowRef) => string[];
  /**
   * Paso 3 de enlaces de reserva: a quien reservó por el enlace (aún sin chat) se le puede ABRIR el chat con una plantilla
   * aprobada: el flujo arranca solo si TODO lo que envía son plantillas aprobadas (misma regla que el cumpleaños); si no,
   * queda «omitido» con su motivo y la reserva ya mostró su enlace en pantalla.
   */
  allowOpenChat?: boolean;
  /** Una última revisión por flujo (p. ej. la ventana de 24 h): si devuelve un motivo, el cliente queda omitido. */
  gate?: (flow: FlowRef) => Promise<{ reason: SkipReason; detail?: Record<string, unknown> } | null>;
};

/**
 * Para un contacto SIN chat real: ¿el flujo puede arrancar igual? Solo si no hace más que etiquetar y el contacto no es
 * del Laboratorio. Ante la duda (el almacén no sabe responder), no.
 */
export async function runsWithoutChat(store: TriggerStore, organizationId: string, flowId: string, contactId: string): Promise<boolean> {
  if (!store.isTagOnlyFlow || !store.isLabContact) return false;
  return (await store.isTagOnlyFlow(organizationId, flowId)) && !(await store.isLabContact(organizationId, contactId));
}

/** Devuelve cuántas ejecuciones nuevas arrancó (0 si no había flujos, no aplicaba o ya estaban arrancadas). */
export async function emitAutomationEvent(
  event: AutomationEvent,
  store: TriggerStore,
  now: () => Date = () => new Date()
): Promise<number> {
  const flows = (await store.activeFlows(event.organizationId, event.trigger)).filter((f) => event.matches?.(f) ?? true);
  if (flows.length === 0) return 0;
  const keyOf = (flow: FlowRef) => event.dedupeKeyFor?.(flow) ?? event.dedupeKey;
  const skip = async (flow: FlowRef, reason: SkipReason, detail?: Record<string, unknown>) =>
    store.logSkip?.({ organizationId: event.organizationId, flowId: flow.id, contactId: event.contactId, skipKey: keyOf(flow), reason, ...(detail ? { detail } : {}) });

  // Sin chat de WhatsApp real no hay a dónde mandar (y un contacto del Laboratorio jamás recibe nada): no se llena la
  // cola de ejecuciones que fallarían al instante, pero el cliente queda «omitido» con su motivo en cada flujo. La única
  // excepción son los flujos que solo etiquetan (mostrador, alta manual).
  const hasChat = await store.hasRealConversation(event.organizationId, event.contactId);

  let started = 0;
  for (const flow of flows) {
    // Sin chat: puede arrancar un flujo que solo etiqueta, o —si el evento lo permite— uno de plantillas aprobadas, abriendo el chat.
    let openChat = false;
    if (!hasChat && !(await runsWithoutChat(store, event.organizationId, flow.id, event.contactId))) {
      if (!event.allowOpenChat || !store.chatCandidate || !store.sendPlan) {
        await skip(flow, "no_chat_event");
        continue;
      }
      const candidate = await store.chatCandidate(event.organizationId, event.contactId);
      const readiness = chatlessReadiness(await store.sendPlan(event.organizationId, flow.id));
      const decision = decideBirthdayReach({ candidate: { id: event.contactId, hasChat: false, ...candidate }, readiness });
      if (decision.action === "skip") {
        await skip(flow, decision.reason);
        continue;
      }
      openChat = true;
    }
    const blocked = event.gate ? await event.gate(flow) : null;
    if (blocked) {
      await skip(flow, blocked.reason, blocked.detail);
      continue;
    }
    const equivalentKeys = event.equivalentKeysFor?.(flow);
    const inserted = await store.enqueueFirstStep({
      organizationId: event.organizationId,
      flowId: flow.id,
      contactId: event.contactId,
      scheduledFor: event.scheduledFor ?? now(),
      dedupeKey: keyOf(flow),
      ...(event.bookingId ? { bookingId: event.bookingId } : {}),
      ...(event.context || openChat ? { context: { ...(event.context ?? {}), ...(openChat ? { [OPEN_CHAT_KEY]: true } : {}) } } : {}),
      ...(equivalentKeys && equivalentKeys.length > 0 ? { equivalentKeys } : {}),
    });
    if (inserted) started += 1;
  }
  return started;
}
