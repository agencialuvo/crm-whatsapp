import { desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { limpiarCorridas } from "./runner";
import { vistaComparacion } from "./propuestas";

/** 049 — Lecturas de las corridas y sus propuestas. Todo por `scoped()`. */

export async function listarCorridas(organizationId: string) {
  await limpiarCorridas(organizationId).catch(() => {});
  const r = schema.conversationAnalysisRun;
  return getDb()
    .select({
      id: r.id,
      status: r.status,
      candidates: r.candidates,
      selected: r.selected,
      analyzed: r.analyzed,
      skipped: r.skipped,
      error: r.error,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      expiresAt: r.expiresAt,
    })
    .from(r)
    .where(scoped(r.organizationId, organizationId))
    .orderBy(desc(r.startedAt))
    .limit(10);
}

export async function obtenerCorrida(organizationId: string, runId: string) {
  const db = getDb();
  const r = schema.conversationAnalysisRun;
  const [run] = await db.select().from(r).where(scoped(r.organizationId, organizationId, eq(r.id, runId))).limit(1);
  if (!run) return null;
  const p = schema.conversationAnalysisProposal;
  const propuestas = await db
    .select()
    .from(p)
    .where(scoped(p.organizationId, organizationId, eq(p.runId, runId)))
    .orderBy(desc(p.evidenceCount), p.createdAt);
  // Texto actual vs. propuesto de lo que toca el perfil del agente (una sola lectura del perfil).
  const ap = schema.agentProfile;
  const [perfil] = await db
    .select({ tone: ap.tone, greeting: ap.greeting, instructions: ap.instructions })
    .from(ap)
    .where(scoped(ap.organizationId, organizationId))
    .limit(1);
  return {
    run,
    propuestas: propuestas.map((x) => ({
      ...x,
      comparacion: vistaComparacion({ kind: x.kind, status: x.status, payload: x.payload, appliedSnapshot: x.appliedSnapshot }, perfil ?? null),
    })),
  };
}

/** Borra una corrida (y, en cascada, sus propuestas). `false` si no existe en esa organización. */
export async function borrarCorrida(organizationId: string, runId: string): Promise<boolean> {
  const r = schema.conversationAnalysisRun;
  const borradas = await getDb()
    .delete(r)
    .where(scoped(r.organizationId, organizationId, eq(r.id, runId)))
    .returning({ id: r.id });
  return borradas.length > 0;
}
