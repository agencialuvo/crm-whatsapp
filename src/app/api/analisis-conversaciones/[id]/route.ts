import { apiError, withAuth } from "@/lib/api";
import { puertaAnalisis } from "@/server/conversation-analysis/guard";
import { borrarCorrida, obtenerCorrida } from "@/server/conversation-analysis/queries";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  const cerrada = puertaAnalisis(session);
  if (cerrada) return cerrada;
  const { id } = await ctx.params;
  const r = await obtenerCorrida(session.organizationId, id);
  if (!r) return apiError(404, "not_found", "Análisis no encontrado");
  return Response.json({
    run: {
      id: r.run.id,
      status: r.run.status,
      candidates: r.run.candidates,
      selected: r.run.selected,
      analyzed: r.run.analyzed,
      skipped: r.run.skipped,
      strata: r.run.strata,
      tokensIn: r.run.tokensIn,
      tokensOut: r.run.tokensOut,
      report: r.run.report,
      error: r.run.error,
      startedAt: r.run.startedAt,
      finishedAt: r.run.finishedAt,
      expiresAt: r.run.expiresAt,
    },
    proposals: r.propuestas.map((p) => ({
      id: p.id,
      kind: p.kind,
      title: p.title,
      reason: p.reason,
      evidenceCount: p.evidenceCount,
      payload: p.payload,
      status: p.status,
      decidedAt: p.decidedAt,
      revertedAt: p.revertedAt ?? null,
      comparacion: p.comparacion ?? null,
    })),
  });
});

/** Borrar un análisis (y sus propuestas): el dueño decide cuánto se conserva. */
export const DELETE = withAuth(async (session, _req: Request, ctx: Params) => {
  const cerrada = puertaAnalisis(session);
  if (cerrada) return cerrada;
  const { id } = await ctx.params;
  if (!(await borrarCorrida(session.organizationId, id))) return apiError(404, "not_found", "Análisis no encontrado");
  return Response.json({ ok: true });
});
