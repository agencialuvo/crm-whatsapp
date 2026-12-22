import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import {
  MAX_INSTRUCCIONES_PERFIL,
  compararTextos,
  valorNuevoDe,
  type LineaDiff,
} from "@/lib/conversation-analysis/bloques";
import { LIMITES_PROPUESTA, PROPUESTAS_APLICABLES, type TipoPropuesta } from "@/lib/conversation-analysis/esquemas";
import { kbChangeError } from "@/server/ai/kb-limit";

/**
 * 049 — Decidir una propuesta del análisis. SIEMPRE una decisión de una persona (dueño o administrador; la ruta lo
 * exige): aplicar, marcar como revisada o descartar. Nada se aplica solo.
 *
 *  - Aplicar existe para `kb_qa` (crea una P/R por la misma puerta y tope que el Laboratorio), `tono`, `saludo`,
 *    `instrucciones` (reemplaza `agent_profile.instructions`) y `calificacion`/`objeciones`/`contexto` (ponen su bloque
 *    dentro de las instrucciones). El texto lo puede haber editado la persona. Las reglas de escalado y de agenda
 *    son texto revisable: se marcan como revisadas.
 *  - Aplicar es UNA transacción: reclamar la propuesta (`proposed` → `applied`, solo una decisión gana), bloquear la
 *    fila del perfil, guardar la VERSIÓN ANTERIOR en `applied_snapshot` y escribir el valor nuevo. Si algo falla, no
 *    queda nada a medias (ni la propuesta marcada ni el perfil cambiado).
 *  - Revertir (`revertirPropuesta`) devuelve el campo a la versión anterior, pero solo si sigue valiendo lo que esta
 *    propuesta escribió: si alguien (o otra propuesta) lo cambió después, no se pisa (`cambio_posterior`).
 */

export type Decision =
  | { accion: "aplicar"; pregunta?: string; respuesta?: string; texto?: string }
  | { accion: "revisada" }
  | { accion: "descartar" };

export type ResultadoDecision =
  | { ok: true; estado: "applied" | "reviewed" | "dismissed"; kbEntryId?: string }
  | { ok: false; error: "not_found" | "ya_decidida" | "no_aplicable" | "invalido" | "kb_limit" | "sin_perfil"; detalle?: string };

export type ResultadoReversion =
  | { ok: true; estado: "reverted" }
  | { ok: false; error: "not_found" | "no_revertible" | "cambio_posterior" | "sin_perfil"; detalle?: string };

/** Qué columna del perfil toca cada tipo. */
const CAMPO_PERFIL = {
  tono: "tone",
  saludo: "greeting",
  instrucciones: "instructions",
  calificacion: "instructions",
  objeciones: "instructions",
  contexto: "instructions",
} as const satisfies Partial<Record<TipoPropuesta, "tone" | "greeting" | "instructions">>;
type CampoPerfil = (typeof CAMPO_PERFIL)[keyof typeof CAMPO_PERFIL];

const TOPE_TEXTO: Record<string, number> = {
  tono: LIMITES_PROPUESTA.tono,
  saludo: LIMITES_PROPUESTA.saludo,
  instrucciones: LIMITES_PROPUESTA.instrucciones,
  calificacion: LIMITES_PROPUESTA.bloque,
  objeciones: LIMITES_PROPUESTA.bloque,
  contexto: LIMITES_PROPUESTA.bloque,
};

/** Separa la pregunta y la respuesta en la huella de una entrada de la base de conocimiento. */
const SEP_KB = "\u001f";

/** Sale de la transacción deshaciéndola con un resultado de negocio (no es un error). */
class Abortar extends Error {
  constructor(readonly resultado: { ok: false; error: string; detalle?: string }) {
    super("abortar");
  }
}

const valorNuevo = (kind: TipoPropuesta, actual: string | null, texto: string): string => valorNuevoDe(kind, actual, texto);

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

  if (decision.accion !== "aplicar") {
    const nuevo = decision.accion === "revisada" ? "reviewed" : "dismissed";
    // Reclamo atómico: solo una decisión gana.
    const claimed = await db
      .update(p)
      .set({ status: nuevo, decidedBy: userId, decidedAt: new Date() })
      .where(scoped(p.organizationId, organizationId, eq(p.id, proposalId), eq(p.status, "proposed")))
      .returning({ id: p.id });
    return claimed[0] ? { ok: true, estado: nuevo } : { ok: false, error: "ya_decidida" };
  }

  if (!PROPUESTAS_APLICABLES.includes(prop.kind)) return { ok: false, error: "no_aplicable" };
  const payload = prop.payload as { pregunta?: string; respuesta?: string; texto?: string };

  // Validar ANTES de reclamar la propuesta.
  let pregunta = "";
  let respuesta = "";
  let texto = "";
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
    const tope = TOPE_TEXTO[prop.kind] ?? LIMITES_PROPUESTA.regla;
    if (!texto || texto.length > tope) return { ok: false, error: "invalido", detalle: `El texto está vacío o pasa de ${tope} caracteres` };
  }

  try {
    return await db.transaction(async (tx): Promise<ResultadoDecision> => {
      const claimed = await tx
        .update(p)
        .set({ status: "applied", decidedBy: userId, decidedAt: new Date() })
        .where(scoped(p.organizationId, organizationId, eq(p.id, proposalId), eq(p.status, "proposed")))
        .returning({ id: p.id });
      if (!claimed[0]) throw new Abortar({ ok: false, error: "ya_decidida" });

      if (prop.kind === "kb_qa") {
        const id = newId("kbEntry");
        await tx.insert(schema.kbEntry).values({ id, organizationId, kind: "qa", question: pregunta, answer: respuesta });
        await tx
          .update(p)
          .set({ appliedKbEntryId: id, appliedSnapshot: { campo: "kb", anterior: id, aplicado: `${pregunta}${SEP_KB}${respuesta}` } })
          .where(scoped(p.organizationId, organizationId, eq(p.id, proposalId)));
        return { ok: true, estado: "applied", kbEntryId: id };
      }

      const campo: CampoPerfil = CAMPO_PERFIL[prop.kind as keyof typeof CAMPO_PERFIL];
      const ap = schema.agentProfile;
      // Bloqueo de la fila: nadie cambia el campo entre leer la versión anterior y escribir la nueva.
      const [perfil] = await tx
        .select({ tone: ap.tone, greeting: ap.greeting, instructions: ap.instructions })
        .from(ap)
        .where(scoped(ap.organizationId, organizationId))
        .for("update")
        .limit(1);
      if (!perfil) throw new Abortar({ ok: false, error: "sin_perfil" });
      const anterior = perfil[campo];
      const nuevo = valorNuevo(prop.kind, anterior, texto);
      if (campo === "instructions" && nuevo.length > MAX_INSTRUCCIONES_PERFIL) {
        throw new Abortar({ ok: false, error: "invalido", detalle: `Las instrucciones quedarían de más de ${MAX_INSTRUCCIONES_PERFIL} caracteres` });
      }
      await tx
        .update(ap)
        .set({ [campo]: nuevo, updatedAt: new Date() })
        .where(scoped(ap.organizationId, organizationId));
      await tx
        .update(p)
        .set({ appliedSnapshot: { campo, anterior, aplicado: nuevo } })
        .where(scoped(p.organizationId, organizationId, eq(p.id, proposalId)));
      return { ok: true, estado: "applied" };
    });
  } catch (err) {
    if (err instanceof Abortar) return err.resultado as ResultadoDecision;
    throw err;
  }
}

/**
 * Revierte una propuesta APLICADA: devuelve el campo del perfil (o borra la P/R creada) a la versión guardada al
 * aplicar. Una persona (dueño o administrador; la ruta lo exige). Si el campo ya no vale lo que la propuesta escribió,
 * no se toca: `cambio_posterior`.
 */
export async function revertirPropuesta(organizationId: string, userId: string, proposalId: string): Promise<ResultadoReversion> {
  const db = getDb();
  const p = schema.conversationAnalysisProposal;
  try {
    return await db.transaction(async (tx): Promise<ResultadoReversion> => {
      const [prop] = await tx
        .select()
        .from(p)
        .where(scoped(p.organizationId, organizationId, eq(p.id, proposalId)))
        .for("update")
        .limit(1);
      if (!prop) throw new Abortar({ ok: false, error: "not_found" });
      if (prop.status !== "applied") throw new Abortar({ ok: false, error: "no_revertible", detalle: "Solo se revierte una propuesta aplicada" });
      const snap = prop.appliedSnapshot;
      if (!snap) throw new Abortar({ ok: false, error: "no_revertible", detalle: "Se aplicó antes de guardar versiones: no hay versión anterior" });

      if (snap.campo === "kb") {
        const k = schema.kbEntry;
        const [entrada] = await tx.select({ question: k.question, answer: k.answer }).from(k).where(scoped(k.organizationId, organizationId, eq(k.id, snap.anterior ?? ""))).limit(1);
        if (entrada) {
          if (`${entrada.question ?? ""}${SEP_KB}${entrada.answer ?? ""}` !== snap.aplicado) {
            throw new Abortar({ ok: false, error: "cambio_posterior", detalle: "La pregunta se editó después de aplicarla" });
          }
          await tx.delete(k).where(scoped(k.organizationId, organizationId, eq(k.id, snap.anterior ?? "")));
        }
        // Si ya no existe, el resultado deseado (que no esté) ya se cumple.
      } else {
        const campo = snap.campo as CampoPerfil;
        if (campo !== "tone" && campo !== "greeting" && campo !== "instructions") {
          throw new Abortar({ ok: false, error: "no_revertible", detalle: "Versión desconocida" });
        }
        const ap = schema.agentProfile;
        const [perfil] = await tx
          .select({ tone: ap.tone, greeting: ap.greeting, instructions: ap.instructions })
          .from(ap)
          .where(scoped(ap.organizationId, organizationId))
          .for("update")
          .limit(1);
        if (!perfil) throw new Abortar({ ok: false, error: "sin_perfil" });
        if ((perfil[campo] ?? null) !== (snap.aplicado ?? null)) {
          throw new Abortar({ ok: false, error: "cambio_posterior", detalle: "El valor cambió después de aplicar esta propuesta; revísalo a mano" });
        }
        await tx
          .update(ap)
          .set({ [campo]: snap.anterior, updatedAt: new Date() })
          .where(scoped(ap.organizationId, organizationId));
      }
      await tx
        .update(p)
        .set({ status: "reverted", revertedBy: userId, revertedAt: new Date() })
        .where(scoped(p.organizationId, organizationId, eq(p.id, proposalId)));
      return { ok: true, estado: "reverted" };
    });
  } catch (err) {
    if (err instanceof Abortar) return err.resultado as ResultadoReversion;
    throw err;
  }
}

export type VistaComparacion = {
  /** El valor vigente hoy del campo que la propuesta tocaría (o tocó). */
  actual: string | null;
  /** Cómo quedaría (abierta) o quedó (aplicada) ese campo. */
  propuesto: string;
  diff: LineaDiff[];
  /** Solo `instrucciones` abierta: las instrucciones cambiaron desde que se redactó el borrador. */
  baseCambio?: boolean;
  /** Se puede revertir: aplicada, con versión guardada y el campo aún vale lo aplicado. */
  revertible?: boolean;
};

/**
 * Texto actual vs. propuesto de una propuesta sobre el perfil del agente. `null` para los tipos sin comparación
 * (P/R, reglas de solo lectura).
 */
export function vistaComparacion(
  prop: { kind: TipoPropuesta; status: string; payload: Record<string, unknown>; appliedSnapshot: { campo: string; anterior: string | null; aplicado: string | null } | null },
  perfil: { tone: string | null; greeting: string | null; instructions: string | null } | null
): VistaComparacion | null {
  const campo = CAMPO_PERFIL[prop.kind as keyof typeof CAMPO_PERFIL] as CampoPerfil | undefined;
  if (!campo || !perfil) return null;
  const actual = perfil[campo];
  const texto = typeof prop.payload.texto === "string" ? prop.payload.texto : "";
  const snap = prop.appliedSnapshot;
  if (prop.status === "applied" && snap && snap.campo === campo) {
    return {
      actual,
      propuesto: snap.aplicado ?? "",
      diff: compararTextos(snap.anterior, snap.aplicado ?? ""),
      revertible: (actual ?? null) === (snap.aplicado ?? null),
    };
  }
  const propuesto = valorNuevo(prop.kind, actual, texto);
  const vista: VistaComparacion = { actual, propuesto, diff: compararTextos(actual, propuesto) };
  if (prop.kind === "instrucciones" && typeof prop.payload.base === "string") vista.baseCambio = prop.payload.base !== (actual ?? "");
  return vista;
}
