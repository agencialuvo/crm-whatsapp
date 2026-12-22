import { apiError, withAuth } from "@/lib/api";
import {
  completarParametros,
  entradaDeQuery,
  parametrosAnalisisSchema,
} from "@/lib/conversation-analysis/parametros";
import { puertaAnalisis } from "@/server/conversation-analysis/guard";
import { estimarAnalisis } from "@/server/conversation-analysis/runner";

export const dynamic = "force-dynamic";

/**
 * Cuántas conversaciones se leerían y cuánto cuesta aproximadamente, SIN llamar al modelo. Acepta los mismos
 * parámetros que el lanzamiento (`?chats=20&mensajesPorChat=50&ventanaDias=60&estratos=cita,larga`) con el mismo
 * esquema; fuera de opciones o de rango → 422.
 */
export const GET = withAuth(async (session, req: Request) => {
  const cerrada = puertaAnalisis(session);
  if (cerrada) return cerrada;
  const parametros = parametrosAnalisisSchema.safeParse(entradaDeQuery(new URL(req.url).searchParams));
  if (!parametros.success) {
    return apiError(422, "parametros_invalidos", parametros.error.issues.map((i) => i.message).join("; "));
  }
  return Response.json(await estimarAnalisis(session.organizationId, new Date(), completarParametros(parametros.data)));
});
