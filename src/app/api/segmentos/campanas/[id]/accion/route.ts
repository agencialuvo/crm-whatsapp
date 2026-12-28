import { parseBody, withAuth } from "@/lib/api";
import { accionCampanaSchema } from "@/lib/segments/campana";
import { automationErrorResponse, automationGate } from "@/server/automation/http";
import { accionDeCampana } from "@/server/segments/campanas";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Lanzar, pausar, reanudar o cancelar. Lanzar es lo ÚNICO que empieza a enviar y la persona lo pide a propósito con
 * este POST. 404 si no existe · 409 si el estado no lo permite o el flujo está apagado · 422 si el flujo ya no sirve.
 */
export const POST = withAuth(async (session, req: Request, ctx: Params) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const { id } = await ctx.params;
  const body = await parseBody(req, accionCampanaSchema);
  if (!body.ok) return body.response;
  try {
    return Response.json({ campana: await accionDeCampana(session.organizationId, id, body.data.accion) });
  } catch (err) {
    return automationErrorResponse(err);
  }
});
