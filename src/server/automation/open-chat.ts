import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { getOrCreateConversation } from "@/server/inbox/ingest";
import { loadTarget } from "@/server/automation/queue";
import type { Target } from "@/server/automation/engine";

/**
 * Abre el chat de WhatsApp de un cliente que nunca escribió, para que una automatización le mande una PLANTILLA aprobada
 * (el motor solo llega aquí con plantilla aprobada, en una ejecución que lo permite: cumpleaños, envíos pendientes o recompra).
 *
 * Es solo crear la conversación — la misma puerta que «Iniciar conversación» de Contactos — con estas garantías:
 * - NO crea un lead ni lo mueve de etapa (el lead nace cuando el cliente escribe; lo que envía un flujo es `automatico` y
 *   no avanza el embudo), así que no dispara «Lead nuevo», «Cambio de etapa» ni ningún otro flujo.
 * - El agente de IA queda APAGADO en esa conversación: si el cliente responde al saludo lo atiende una persona.
 * - Un contacto dado de baja, del Laboratorio o sin número no recibe chat (`null`).
 * - Registrar al cliente en el sistema ya cuenta como que aceptó recibir WhatsApp (decisión del negocio): no se pide
 *   una marca aparte. Quien pide no recibir mensajes queda dado de baja y no se le escribe.
 */
export async function openConversationForAutomation(organizationId: string, contactId: string): Promise<Target | null> {
  const c = schema.contact;
  const [contact] = await getDb()
    .select({ phone: c.phone, waIdentity: c.waIdentity, optedOutAt: c.optedOutAt })
    .from(c)
    .where(scoped(c.organizationId, organizationId, eq(c.id, contactId)))
    .limit(1);
  if (!contact || contact.optedOutAt) return null;
  const reachable = !!contact.phone?.trim() || (!!contact.waIdentity && !contact.waIdentity.startsWith("bsuid:"));
  if (!reachable) return null;
  const conversation = await getOrCreateConversation(organizationId, contactId, { aiEnabled: false });
  if (conversation.isTest) return null;
  return loadTarget(organizationId, contactId);
}

