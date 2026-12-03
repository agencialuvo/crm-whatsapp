import { withAuth } from "@/lib/api";
import { automationErrorResponse, automationGate } from "@/server/automation/http";
import { loadFlow } from "@/server/automation/flows";
import { flowReadiness } from "@/server/automation/readiness";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** ¿El flujo está listo para encenderse? (bloqueos y avisos) y qué tiene programado hoy. Dueño/administrador. */
export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const { id } = await ctx.params;
  try {
    await loadFlow(session.organizationId, id);
    return Response.json(await flowReadiness(session.organizationId, id));
  } catch (err) {
    return automationErrorResponse(err);
  }
});
