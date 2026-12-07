import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { LIMITES_PROPUESTA, PROPUESTAS_APLICABLES } from "@/lib/conversation-analysis/esquemas";
import { updateAgentProfile } from "@/server/ai/agent-profile";
import { kbChangeError } from "@/server/ai/kb-limit";

/**
 * 049 — Decidir una propuesta del análisis. SIEMPRE una decisión de una persona (dueño o administrador; la ruta lo
 * exige): aplicar, marcar como revisada o descartar. Nada se aplica solo.
 *
 *  - Aplicar solo existe para `kb_qa` (crea una P/R por la misma puerta y tope que el Laboratorio), `tono` y `saludo`
 *    (reemplazan el valor del perfil del agente con el texto, ya editado por la persona). Las reglas de escalado y de
 *    agenda son texto revisable: se marcan como revisadas.
 *  - Una propuesta se decide UNA vez: el cambio de estado es condicional (`proposed` → …) y, si aplicar falla, vuelve
 *    a `proposed`.
 */

export type Decision =
  | { accion: "aplicar"; pregunta?: string; respuesta?: string; texto?: string }
  | { accion: "revisada" }
  | { accion: "descartar" };

export type ResultadoDecision =
  | { ok: true; estado: "applied" | "reviewed" | "dismissed"; kbEntryId?: string }
  | { ok: false; error: "not_found" | "ya_decidida" | "no_aplicable" | "invalido" | "kb_limit" | "sin_perfil"; detalle?: string };

export async function decidirPropuesta(
  organizationId: string,
  userId: string,
  proposalId: string,
  decision: Decision
): Promise<ResultadoDecision> {
  const db = getDb();
  const p = schema.conversationAnalysisProposal;
  const [prop] = await db.select().from(p).where(scoped(p.organizationId, organizationId, eq(p.id, proposalId))).limit(1);
  if (!prop) return { ok: false, error: "not_found" };
  if (prop.status !== "proposed") return { ok: false, error: "ya_decidida" };

  const payload = prop.payload as { pregunta?: string; respuesta?: string; texto?: string };

  // Validar ANTES de reclamar la propuesta.
  let pregunta = "";
  let respuesta = "";
  let texto = "";
  if (decision.accion === "aplicar") {
    if (!PROPUESTAS_APLICABLES.includes(prop.kind)) return { ok: false, error: "no_aplicable" };
    if (prop.kind === "kb_qa") {
      pregunta = (decision.pregunta ?? payload.pregunta ?? "").trim();
      respuesta = (decision.respuesta ?? payload.respuesta ?? "").trim();
      if (!pregunta || !respuesta || pregunta.length > LIMITES_PROPUESTA.pregunta || respuesta.length > LIMITES_PROPUESTA.respuesta) {
        return { ok: false, error: "invalido", detalle: "La pregunta o la respuesta están vacías o son demasiado largas" };
      }
      const limite = await kbChangeError(organizationId, { add: { kind: "qa", question: pregunta, answer: respuesta, content: null } });
      if (limite) return { ok: false, error: "kb_limit", detalle: limite };
    } else {
      texto = (decision.texto ?? payload.texto ?? "").trim();
      const tope = prop.kind === "tono" ? LIMITES_PROPUESTA.tono : LIMITES_PROPUESTA.saludo;
      if (!texto || texto.length > tope) return { ok: false, error: "invalido", detalle: `El texto está vacío o pasa de ${tope} caracteres` };
    }
  }

  const nuevo = decision.accion === "aplicar" ? "applied" : decision.accion === "revisada" ? "reviewed" : "dismissed";
  // Reclamo atómico: solo una decisión gana.
  const claimed = await db
    .update(p)
    .set({ status: nuevo, decidedBy: userId, decidedAt: new Date() })
    .where(scoped(p.organizationId, organizationId, eq(p.id, proposalId), eq(p.status, "proposed")))
    .returning({ id: p.id });
  if (!claimed[0]) return { ok: false, error: "ya_decidida" };
  if (decision.accion !== "aplicar") return { ok: true, estado: nuevo };

  const revertir = () =>
    db
      .update(p)
      .set({ status: "proposed", decidedBy: null, decidedAt: null })
      .where(and(eq(p.organizationId, organizationId), eq(p.id, proposalId)))
      .catch(() => {});
  try {
    if (prop.kind === "kb_qa") {
      const id = newId("kbEntry");
      await db.insert(schema.kbEntry).values({ id, organizationId, kind: "qa", question: pregunta, answer: respuesta });
      await db.update(p).set({ appliedKbEntryId: id }).where(scoped(p.organizationId, organizationId, eq(p.id, proposalId)));
      return { ok: true, estado: "applied", kbEntryId: id };
    }
    const ok = await updateAgentProfile(organizationId, prop.kind === "tono" ? { tone: texto } : { greeting: texto });
    if (!ok) {
      await revertir();
      return { ok: false, error: "sin_perfil" };
    }
    return { ok: true, estado: "applied" };
  } catch (err) {
    await revertir();
    throw err;
  }
}
