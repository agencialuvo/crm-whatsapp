import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { puertaAnalisis } from "@/server/conversation-analysis/guard";
import { decidirPropuesta } from "@/server/conversation-analysis/propuestas";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Decidir una propuesta: `aplicar` (P/R de la base de conocimiento, tono, saludo, instrucciones y los bloques de
 * preguntas, objeciones y contexto; el texto ya editado por la persona llega aquí; se guarda la versión anterior), `revisada` (reglas de escalado y de agenda: texto revisable) o `descartar`.
 */
const bodySchema = z.discriminatedUnion("accion", [
  z.object({
    accion: z.literal("aplicar"),
    pregunta: z.string().trim().max(500).optional(),
    respuesta: z.string().trim().max(4000).optional(),
    texto: z.string().trim().max(6000).optional(),
  }),
  z.object({ accion: z.literal("revisada") }),
  z.object({ accion: z.literal("descartar") }),
]);

export const POST = withAuth(async (session, req: Request, ctx: Params) => {
  const cerrada = puertaAnalisis(session);
  if (cerrada) return cerrada;
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  const { id } = await ctx.params;
  const r = await decidirPropuesta(session.organizationId, session.userId, id, body.data);
  if (r.ok) return Response.json(r);
  switch (r.error) {
    case "not_found":
      return apiError(404, "not_found", "Propuesta no encontrada");
    case "ya_decidida":
      return apiError(409, "ya_decidida", "Esta propuesta ya se decidió");
    case "no_aplicable":
      return apiError(422, "no_aplicable", "Esta propuesta es solo una sugerencia: márcala como revisada");
    case "kb_limit":
      return apiError(422, "kb_limit", r.detalle ?? "Límite de la base de conocimiento");
    case "sin_perfil":
      return apiError(404, "not_found", "El agente no tiene perfil");
    default:
      return apiError(422, "invalido", r.detalle ?? "Propuesta inválida");
  }
});
