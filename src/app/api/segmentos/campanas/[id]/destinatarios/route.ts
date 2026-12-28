import { apiError, withAuth } from "@/lib/api";
import { destinatariosQuerySchema } from "@/lib/segments/campana";
import { automationGate } from "@/server/automation/http";
import { listarDestinatarios, obtenerCampana } from "@/server/segments/campanas";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Los destinatarios de una campaña (también los que no recibieron nada, con su motivo), por página y estado. */
export const GET = withAuth(async (session, req: Request, ctx: Params) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const { id } = await ctx.params;
  const q = destinatariosQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return apiError(422, "invalid_query", q.error.issues[0]?.message ?? "Consulta inválida");
  if (!(await obtenerCampana(session.organizationId, id))) return apiError(404, "not_found", "La campaña no existe");
  return Response.json(await listarDestinatarios(session.organizationId, id, q.data));
});
