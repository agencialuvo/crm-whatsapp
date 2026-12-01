import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { graphRequest } from "@/lib/meta/client";
import { getCredentialsByOrg } from "@/server/whatsapp/credentials";

/**
 * «Escribiendo…» en WhatsApp: la Cloud API lo muestra junto con la marca de LEÍDO del último mensaje del cliente
 * (no existe uno sin el otro). Dura hasta ~25 s o hasta que llega la respuesta. Best-effort: nunca lanza; quien lo
 * pide sigue igual si falla.
 *
 * Lo usan el cerebro externo (`POST /api/bot/typing`, que antes revisa Laboratorio, IA en pausa y números ignorados)
 * y el agente incluido al empezar un turno real en WhatsApp con el indicador encendido. Aquí NO se revisa el
 * Laboratorio: quien llama nunca lo pide para una conversación `is_test`.
 */
export type TypingResult = { ok: true } | { ok: false; reason: "no_inbound" | "no_connection" | "meta_error" };

export async function sendTypingIndicator(organizationId: string, conversationId: string): Promise<TypingResult> {
  try {
    const msgs = await getDb()
      .select({ waMessageId: schema.message.waMessageId })
      .from(schema.message)
      .where(
        and(
          eq(schema.message.organizationId, organizationId),
          eq(schema.message.conversationId, conversationId),
          eq(schema.message.direction, "in"),
          isNotNull(schema.message.waMessageId)
        )
      )
      .orderBy(desc(schema.message.createdAt))
      .limit(1);
    const wamid = msgs[0]?.waMessageId;
    if (!wamid) return { ok: false, reason: "no_inbound" };

    const creds = await getCredentialsByOrg(organizationId);
    if (!creds) return { ok: false, reason: "no_connection" };

    await graphRequest(`${creds.phoneNumberId}/messages`, {
      method: "POST",
      token: creds.token,
      body: {
        messaging_product: "whatsapp",
        status: "read",
        message_id: wamid,
        typing_indicator: { type: "text" },
      },
    });
    return { ok: true };
  } catch {
    return { ok: false, reason: "meta_error" };
  }
}
