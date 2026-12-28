import { parseBody, withAuth } from "@/lib/api";
import { vistaPreviaSchema } from "@/lib/segments/filtros";
import { automationGate } from "@/server/automation/http";
import { calcularVistaPrevia } from "@/server/segments/vista-previa";

export const dynamic = "force-dynamic";

/**
 * Segmentos — vista previa. SOLO LECTURA: es un POST únicamente porque los filtros no caben bien en una URL; no
 * escribe nada, no encola y no envía. Dueño/administrador; sin `AUTOMATIONS` → 404 (mismo trato que Automatizaciones).
 */
export const POST = withAuth(async (session, req: Request) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const body = await parseBody(req, vistaPreviaSchema);
  if (!body.ok) return body.response;
  return Response.json(await calcularVistaPrevia(session.organizationId, body.data));
});
