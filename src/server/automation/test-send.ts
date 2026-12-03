import { eq } from "drizzle-orm";
import { sendMediaConfigSchema, sendWhatsappConfigSchema } from "@/lib/automation";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { todayInTz } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { AutomationError } from "@/server/automation/http";
import { loadFlow } from "@/server/automation/flows";
import { sampleRender } from "@/server/automation/readiness";
import { dbTriggerStore } from "@/server/automation/trigger-store";
import { getOrCreateConversation } from "@/server/inbox/ingest";
import { sendLibraryMedia, sendText } from "@/server/inbox/send";
import { sendTemplate } from "@/server/whatsapp/templates";

/**
 * «Probar con un número»: manda el PRIMER mensaje del flujo a un contacto que elige el dueño (normalmente su propio
 * número), con datos de muestra en las variables, para ver cómo llega antes de encenderlo.
 *
 * - No arranca una ejecución, no deja historial ni cuenta para el tope o los informes: es solo un mensaje.
 * - Funciona con el flujo apagado. Respeta la baja del contacto, el Laboratorio (nunca a la API real) y la ventana de
 *   24 h (texto libre o adjunto solo si ese contacto escribió en las últimas 24 h; una plantilla, siempre).
 * - Si el contacto no tiene chat, se abre (sin agente) solo para una plantilla.
 */
export async function sendFlowTest(input: { organizationId: string; flowId: string; contactId: string }): Promise<{ sent: string }> {
  const { organizationId, flowId, contactId } = input;
  const flow = await loadFlow(organizationId, flowId);
  const plan = await dbTriggerStore.sendPlan!(organizationId, flowId);
  if (!plan.first) throw new AutomationError("nothing_to_send", 422, "Este flujo no envía mensajes todavía");

  const c = schema.contact;
  const [contact] = await getDb()
    .select({ name: c.name, optedOutAt: c.optedOutAt, phone: c.phone })
    .from(c)
    .where(scoped(c.organizationId, organizationId, eq(c.id, contactId)))
    .limit(1);
  if (!contact) throw new AutomationError("not_found", 404, "El contacto no existe");
  if (contact.optedOutAt) throw new AutomationError("opted_out", 422, "Ese contacto pidió no recibir mensajes automáticos");

  const s = schema.automationStep;
  const [step] = await getDb()
    .select({ config: s.config })
    .from(s)
    .where(scoped(s.organizationId, organizationId, eq(s.id, plan.first.stepId)))
    .limit(1);
  if (!step) throw new AutomationError("nothing_to_send", 422, "Este flujo no envía mensajes todavía");

  const hasChat = await dbTriggerStore.hasRealConversation(organizationId, contactId);
  if (!hasChat && plan.first.kind !== "template") {
    throw new AutomationError("window_closed", 422, "Ese contacto no tiene chat: sin chat solo se puede probar con una plantilla");
  }
  if (!hasChat && !contact.phone?.trim()) throw new AutomationError("no_phone", 422, "Ese contacto no tiene número de WhatsApp");
  const conversation = await getOrCreateConversation(organizationId, contactId, { aiEnabled: false });

  const timezone = await businessTimezone(organizationId);
  const sample = sampleRender(flow.triggerType, todayInTz(new Date(), timezone));
  const render = (raw: string) => sample(raw.replace(/\{\{\s*(name|nombre)\s*\}\}/gi, contact.name));
  const base = { organizationId, conversationId: conversation.id, automatico: true as const };

  if (plan.first.kind === "media") {
    const cfg = sendMediaConfigSchema.parse(step.config);
    await sendLibraryMedia({ ...base, mediaId: cfg.mediaId, ...(cfg.caption ? { caption: render(cfg.caption) } : {}) });
    return { sent: "adjunto" };
  }
  const cfg = sendWhatsappConfigSchema.parse(step.config);
  if (cfg.templateId) {
    await sendTemplate({ ...base, templateId: cfg.templateId, variables: (cfg.variables ?? []).map(render) });
    return { sent: "plantilla" };
  }
  await sendText({ ...base, text: render(cfg.content ?? "") });
  return { sent: "texto" };
}
