import { apiError, withAuth } from "@/lib/api";
import { puertaAnalisis } from "@/server/conversation-analysis/guard";
import { revertirPropuesta } from "@/server/conversation-analysis/propuestas";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Revertir una propuesta aplicada: devuelve el campo del agente a la versión guardada al aplicar. Solo dueño o
 * administrador. Si el campo cambió después de aplicar, no se pisa (409 `cambio_posterior`).
 */
export const POST = withAuth(async (session, _req: Request, ctx: Params) => {
  const cerrada = puertaAnalisis(session);
  if (cerrada) return cerrada;
  const { id } = await ctx.params;
  const r = await revertirPropuesta(session.organizationId, session.userId, id);
  if (r.ok) return Response.json(r);
  switch (r.error) {
    case "not_found":
      return apiError(404, "not_found", "Propuesta no encontrada");
    case "cambio_posterior":
      return apiError(409, "cambio_posterior", r.detalle ?? "El valor cambió después de aplicar esta propuesta");
    case "sin_perfil":
      return apiError(404, "not_found", "El agente no tiene perfil");
    default:
      return apiError(409, "no_revertible", r.detalle ?? "Esta propuesta no se puede revertir");
  }
});
