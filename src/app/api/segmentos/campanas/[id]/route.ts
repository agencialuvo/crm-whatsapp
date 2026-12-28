import { apiError, withAuth } from "@/lib/api";
import { automationGate } from "@/server/automation/http";
import { obtenerCampana } from "@/server/segments/campanas";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Una campaña con sus contadores. Una de otra organización responde igual que una que no existe (404). */
export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const { id } = await ctx.params;
  const campana = await obtenerCampana(session.organizationId, id);
  if (!campana) return apiError(404, "not_found", "La campaña no existe");
  return Response.json({ campana });
});
