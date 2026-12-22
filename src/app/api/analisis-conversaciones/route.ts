import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { completarParametros, parametrosAnalisisSchema } from "@/lib/conversation-analysis/parametros";
import { listarCorridas } from "@/server/conversation-analysis/queries";
import { puertaAnalisis } from "@/server/conversation-analysis/guard";
import {
  AnalisisConflictError,
  AnalisisLimitError,
  IaNoConfiguradaError,
  iniciarAnalisis,
} from "@/server/conversation-analysis/runner";

export const dynamic = "force-dynamic";

/** Las últimas corridas de ESTA organización (sin informe: el informe va por `[id]`). */
export const GET = withAuth(async (session) => {
  const cerrada = puertaAnalisis(session);
  if (cerrada) return cerrada;
  return Response.json({ runs: await listarCorridas(session.organizationId) });
});

/** Lanzar un análisis exige CONFIRMAR EXPLÍCITAMENTE el aviso en cada corrida (`confirmar: true`). */
const bodySchema = z.object({ confirmar: z.literal(true), parametros: z.unknown().optional() });

export const POST = withAuth(async (session, req: Request) => {
  const cerrada = puertaAnalisis(session);
  if (cerrada) return cerrada;
  const body = await parseBody(req, bodySchema);
  if (!body.ok) {
    return apiError(422, "confirmacion_requerida", "Confirma el aviso de privacidad para lanzar el análisis");
  }
  // Los parámetros se validan con el MISMO esquema que la estimación; fuera de opciones/rango → 422.
  const parametros = parametrosAnalisisSchema.safeParse(body.data.parametros ?? {});
  if (!parametros.success) {
    return apiError(422, "parametros_invalidos", parametros.error.issues.map((i) => i.message).join("; "));
  }
  try {
    const id = await iniciarAnalisis(session.organizationId, session.userId, completarParametros(parametros.data));
    return Response.json({ id }, { status: 202 });
  } catch (err) {
    if (err instanceof IaNoConfiguradaError) {
      return apiError(409, "ia_no_configurada", "Configura tu proveedor de IA en Ajustes → IA para analizar conversaciones");
    }
    if (err instanceof AnalisisConflictError) return apiError(409, "en_curso", "Ya hay un análisis en curso");
    if (err instanceof AnalisisLimitError) return apiError(429, "limite_diario", err.message);
    throw err;
  }
});
