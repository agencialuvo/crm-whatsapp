import { z } from "zod";
import { parseBody, withAuth } from "@/lib/api";
import { MISSED_MAX_PER_SEND } from "@/lib/missed-sends";
import { automationGate } from "@/server/automation/http";
import { listMissedSends, sendMissedNow } from "@/server/automation/missed-sends";

export const dynamic = "force-dynamic";

/**
 * «Envíos pendientes»: lo que una automatización no entregó (saludos y rescates de cumpleaños del mes, flujos por
 * anuncio de los últimos días), con por qué no salió, qué saldría y si hoy se puede enviar. `?flowId=` acota a un
 * flujo. Dueño/administrador; sin `AUTOMATIONS` → 404.
 */
export const GET = withAuth(async (session, req: Request) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const flowId = new URL(req.url).searchParams.get("flowId")?.trim() || undefined;
  return Response.json({ items: await listMissedSends(session.organizationId, { flowId }) });
});

const bodySchema = z
  .object({
    ids: z.array(z.string().trim().min(1).max(300)).min(1).max(MISSED_MAX_PER_SEND),
    /** La pantalla pide confirmación antes; sin esto no se envía nada. */
    confirm: z.literal(true),
  })
  .strict();

/** «Enviar ahora»: el servidor recalcula la lista y solo encola lo que hoy se puede enviar, una vez por pendiente. */
export const POST = withAuth(async (session, req: Request) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  return Response.json(await sendMissedNow(session.organizationId, body.data.ids, session.userId));
});
