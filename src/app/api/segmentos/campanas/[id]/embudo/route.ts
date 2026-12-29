import { apiError, withAuth } from "@/lib/api";
import { automationGate } from "@/server/automation/http";
import { embudoDeCampana } from "@/server/segments/metricas";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** El embudo de una campaña: envío, exclusiones, respuesta por botón y conversión. De otra organización responde 404. */
export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const { id } = await ctx.params;
  const embudo = await embudoDeCampana(session.organizationId, id);
  if (!embudo) return apiError(404, "not_found", "La campaña no existe");
  return Response.json({ embudo });
});
