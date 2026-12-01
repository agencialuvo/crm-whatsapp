import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { apiError, parseBody } from "@/lib/api";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { sendTypingIndicator } from "@/server/whatsapp/typing";
import { isConversationSilenced } from "@/server/ai/ignored";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ conversationId: z.string().min(1) });

/**
 * Indicador "escribiendo…" + marcar leído el último inbound.
 * POST /api/bot/typing {conversationId}
 *
 * Best-effort por contrato: al bot JAMÁS le vale reintentar esto — si Meta
 * falla se responde 200 {ok:false} y la conversación sigue. El indicador
 * dura hasta ~25 s o hasta que llegue la respuesta real.
 */
export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;

  const organizationId = await resolveInstanceOrg();
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const convs = await db
    .select()
    .from(schema.conversation)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, body.data.conversationId)
      )
    )
    .limit(1);
  const conv = convs[0];
  if (!conv) return apiError(404, "not_found", "Conversación no encontrada");
  if (conv.isTest) {
    // Sandbox: jamás toca la API real (guardrail del Laboratorio).
    return Response.json({ ok: false, reason: "sandbox" });
  }
  if (!conv.aiEnabled || conv.handoffAt) {
    // Handoff/IA pausada: un humano atiende — "escribiendo…" aquí sería
    // mentirle al cliente. Se omite sin tocar Meta.
    return Response.json({ ok: false, reason: "ai_paused" });
  }
  // Números ignorados: el agente no le contesta a esta persona, así que tampoco se le muestra «escribiendo…».
  if (await isConversationSilenced(organizationId, conv.id)) {
    return Response.json({ ok: false, reason: "ai_paused", ignored: true });
  }

  // La marca de leído + «escribiendo…» (misma lógica que usa el agente incluido).
  const r = await sendTypingIndicator(organizationId, conv.id);
  if (r.ok) return Response.json({ ok: true });
  if (r.reason === "no_connection") return apiError(409, "no_connection", "WhatsApp no está conectado");
  return Response.json({ ok: false, reason: r.reason });
}
