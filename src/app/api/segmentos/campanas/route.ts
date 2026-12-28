import { parseBody, withAuth } from "@/lib/api";
import { crearCampanaSchema } from "@/lib/segments/campana";
import { automationErrorResponse, automationGate } from "@/server/automation/http";
import { crearCampana, listarCampanas } from "@/server/segments/campanas";

export const dynamic = "force-dynamic";

/** Segmentos — campañas. Mismo trato que Automatizaciones: sin `AUTOMATIONS` → 404; solo dueño/administrador. */

export const GET = withAuth(async (session) => {
  const denied = automationGate(session);
  if (denied) return denied;
  return Response.json({ campanas: await listarCampanas(session.organizationId) });
});

/** Crea un BORRADOR: calcula y guarda la audiencia, pero no envía nada. 422 si el flujo no sirve o no hay a quién escribirle. */
export const POST = withAuth(async (session, req: Request) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const body = await parseBody(req, crearCampanaSchema);
  if (!body.ok) return body.response;
  try {
    return Response.json({ campana: await crearCampana(session.organizationId, session.userId, body.data) }, { status: 201 });
  } catch (err) {
    return automationErrorResponse(err);
  }
});
