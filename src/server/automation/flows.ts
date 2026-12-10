import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { flowReadiness } from "@/server/automation/readiness";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import {
  FLOW_TRIGGER_TYPES,
  MAX_STEPS_PER_FLOW,
  STEP_TYPES,
  parseStepConfig,
  parseTriggerConfigFor,
  type FlowCreateInput,
  type FlowPatchInput,
  type FlowTriggerType,
  type StepCreateInput,
  type StepPatchInput,
  type StepType,
} from "@/lib/automation-schemas";
import type { PickerNode } from "@/lib/ad-picker";
import { CODE_JS_MAX_PER_FLOW, adScopeOf, parseAdReferralConfig } from "@/lib/automation";
import { autoLayout } from "@/lib/automation-graph";
import { codeJsEnabled } from "@/server/automation/flag";
import { describeAdTrigger, nextCopyName } from "@/lib/automation-dto";
import { resolveOption } from "@/server/automation/ad-options";
import { AutomationError } from "@/server/automation/http";
import { syncEdges } from "@/server/automation/graph";
import { existingTagIds } from "@/server/tags/store";
import { activeFlowLimitOf, canActivateFlow, flowLimitMessage } from "@/lib/plan-limits";
import { getOrganizationContext } from "@/server/business/organization-context";

/**
 * Automatizaciones — gestión de flujos y pasos (lo que usan las rutas de `/api/automations`).
 *
 * Toda consulta pasa por `scoped()`: un id de OTRA organización responde igual que uno que no
 * existe (404), sin revelar que existe. Las entradas ya vienen validadas por Zod; aquí van las reglas
 * que necesitan la base (la etapa y la plantilla existen, el flujo tiene pasos, el tope de nodos).
 */

type FlowRow = typeof schema.automationFlow.$inferSelect;
type StepRow = typeof schema.automationStep.$inferSelect;

const notFound = () => new AutomationError("not_found", 404, "El flujo no existe");

export function serializeFlow(f: FlowRow) {
  return {
    id: f.id,
    name: f.name,
    triggerType: f.triggerType,
    triggerConfig: (f.triggerConfig ?? null) as Record<string, unknown> | null,
    active: f.active,
    holdAgent: f.holdAgent,
    editorMode: f.editorMode,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
  };
}

export function serializeStep(s: StepRow, order?: number) {
  return {
    id: s.id,
    flowId: s.flowId,
    stepType: s.stepType,
    config: s.config as Record<string, unknown>,
    positionX: s.positionX,
    positionY: s.positionY,
    // El orden de ejecución (1, 2, 3…): el del lienzo, de arriba abajo y de izquierda a derecha.
    ...(order !== undefined ? { order } : {}),
  };
}

/**
 * Mientras un flujo se edita en el lienzo, la API de pasos de la lista no puede tocarlo: crear o borrar un paso
 * dejaría uno huérfano o desfasado de las aristas dibujadas (spec 036, D6).
 */
function assertSimpleMode(flow: FlowRow) {
  if (flow.editorMode === "canvas") {
    throw new AutomationError(
      "canvas_mode",
      409,
      "Este flujo se edita en el Modo Visual. Cambia al Modo Simple para editar sus pasos como lista."
    );
  }
}

export async function loadFlow(organizationId: string, id: string): Promise<FlowRow> {
  const f = schema.automationFlow;
  const [row] = await getDb()
    .select()
    .from(f)
    .where(scoped(f.organizationId, organizationId, eq(f.id, id)))
    .limit(1);
  if (!row) throw notFound();
  return row;
}

/** El orden de ejecución: el mismo criterio con que el worker y los disparadores eligen el paso. */
const stepOrder = () => [
  asc(schema.automationStep.positionY),
  asc(schema.automationStep.positionX),
  asc(schema.automationStep.id),
];

async function countStepsOfType(organizationId: string, flowId: string, stepType: string): Promise<number> {
  const s = schema.automationStep;
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(s)
    .where(scoped(s.organizationId, organizationId, eq(s.flowId, flowId), eq(s.stepType, stepType as StepType)));
  return row?.n ?? 0;
}

async function countSteps(organizationId: string, flowId: string): Promise<number> {
  const s = schema.automationStep;
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(s)
    .where(scoped(s.organizationId, organizationId, eq(s.flowId, flowId)));
  return row?.n ?? 0;
}

/** `stage_changed` con etapa: la etapa debe ser de esta organización (no se guarda una referencia ajena). */
export async function assertStageOwned(organizationId: string, config: Record<string, unknown> | null) {
  const stageId = config?.toStageId;
  if (typeof stageId !== "string") return;
  const st = schema.pipelineStage;
  const [row] = await getDb()
    .select({ id: st.id })
    .from(st)
    .where(scoped(st.organizationId, organizationId, eq(st.id, stageId)))
    .limit(1);
  if (!row) throw new AutomationError("stage_not_found", 422, "La etapa elegida no existe");
}

/** Las etiquetas y etapas que referencia un paso deben ser de esta organización (nunca una referencia ajena). */
export async function assertRefsOwned(organizationId: string, config: Record<string, unknown>) {
  type Rule = { type?: string; tagId?: string; stageId?: string } | null;
  const rule = (config.rule ?? null) as Rule;
  // Un switch lleva una regla por caso: todas se comprueban (nunca se guarda una etiqueta o etapa ajena).
  const caseRules = Array.isArray(config.cases) ? (config.cases as { rule?: Rule }[]).map((k) => k?.rule ?? null) : [];
  const tagIds = new Set<string>();
  const stageIds = new Set<string>();
  if (typeof config.tagId === "string") tagIds.add(config.tagId);
  if (typeof config.stageId === "string") stageIds.add(config.stageId);
  for (const r of [rule, ...caseRules]) {
    if (typeof r?.tagId === "string") tagIds.add(r.tagId);
    if (typeof r?.stageId === "string") stageIds.add(r.stageId);
  }
  if (tagIds.size > 0) {
    const owned = await existingTagIds(organizationId, [...tagIds]);
    if ([...tagIds].some((id) => !owned.has(id))) throw new AutomationError("tag_not_found", 422, "La etiqueta elegida no existe");
  }
  for (const stageId of stageIds) await assertStageOwned(organizationId, { toStageId: stageId });
  // `send_media`: el archivo elegido debe ser de la biblioteca de ESTA organización.
  if (typeof config.mediaId === "string") {
    const m = schema.mediaLibraryItem;
    const [row] = await getDb()
      .select({ id: m.id })
      .from(m)
      .where(scoped(m.organizationId, organizationId, eq(m.id, config.mediaId)))
      .limit(1);
    if (!row) throw new AutomationError("media_not_found", 422, "El archivo elegido ya no está en la biblioteca");
  }
}

/** `booking_confirmed` lee la cita del flujo: solo tiene sentido si el disparador es de cita. */
function assertConditionFitsFlow(triggerType: string, config: Record<string, unknown>) {
  const rule = (config.rule ?? null) as { type?: string } | null;
  if (rule?.type === "booking_confirmed" && !triggerType.startsWith("booking_")) {
    throw new AutomationError(
      "condition_requires_booking",
      422,
      "«La cita está confirmada» solo se puede usar en flujos que empiezan con una cita"
    );
  }
}

/** Una plantilla de un paso debe existir en esta organización (que esté aprobada se exige al enviar). */
export async function assertTemplateOwned(organizationId: string, config: Record<string, unknown>) {
  const templateId = config.templateId;
  if (typeof templateId !== "string") return;
  const t = schema.template;
  const [row] = await getDb()
    .select({ id: t.id })
    .from(t)
    .where(scoped(t.organizationId, organizationId, eq(t.id, templateId)))
    .limit(1);
  if (!row) throw new AutomationError("template_not_found", 422, "La plantilla elegida no existe");
}

/**
 * 047 — Un `adsetId` o `campaignId` debe existir en el catálogo de ESTA organización (un ID mal pegado, o de otra
 * cuenta, daría un flujo que nunca dispara). El `sourceId` (un anuncio) sigue permisivo como siempre: un anuncio puede
 * llegar antes de que el catálogo lo conozca. No se vuelve a exigir cuando el alcance NO cambió (`current`): editar el
 * nombre de un flujo cuya campaña ya no está en Meta no debe fallar.
 */
export async function assertAdScopeOwned(
  organizationId: string,
  value: Record<string, unknown> | null,
  current?: Record<string, unknown> | null
): Promise<void> {
  const cfg = parseAdReferralConfig(value);
  const { level, id } = adScopeOf(cfg);
  if (level !== "adset" && level !== "campaign") return;
  const before = adScopeOf(parseAdReferralConfig(current ?? null));
  if (before.level === level && before.id === id) return;
  const m = schema.metaAd;
  const [row] = await getDb()
    .select({ id: m.id })
    .from(m)
    .where(scoped(m.organizationId, organizationId, eq(m.status, "synced"), eq(level === "adset" ? m.adsetId : m.campaignId, id!)))
    .limit(1);
  if (!row) {
    throw new AutomationError(
      "unknown_ad_scope",
      422,
      level === "adset"
        ? "Ese conjunto no está en tu catálogo de anuncios. Sincroniza desde Meta y elígelo de la lista."
        : "Esa campaña no está en tu catálogo de anuncios. Sincroniza desde Meta y elígela de la lista."
    );
  }
}

/**
 * 047 — El disparador de anuncio con los nombres VIVOS del catálogo, para la lista y el detalle. Una consulta por
 * alcance distinto (pocos); nunca lanza: si el catálogo no se puede leer, el flujo se muestra con su ID.
 */
export async function adTriggerSummaries(
  organizationId: string,
  flows: readonly { id: string; triggerType: string; triggerConfig: unknown }[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const cache = new Map<string, PickerNode | null>();
  for (const f of flows) {
    if (f.triggerType !== "ad_referral") continue;
    const cfg = parseAdReferralConfig(f.triggerConfig);
    const { level, id } = adScopeOf(cfg);
    let node: PickerNode | null = null;
    if (level !== "any") {
      const key = `${level}:${id}`;
      if (!cache.has(key)) {
        cache.set(key, await resolveOption(organizationId, level, id!).catch(() => null));
      }
      node = cache.get(key) ?? null;
    }
    out.set(f.id, describeAdTrigger(cfg, node));
  }
  return out;
}

async function withSummary<T extends { id: string; triggerType: string; triggerConfig: unknown }>(
  organizationId: string,
  flow: T
): Promise<T & { triggerSummary: string | null }> {
  const summary = (await adTriggerSummaries(organizationId, [flow])).get(flow.id) ?? null;
  return { ...flow, triggerSummary: summary };
}

/** Valida los ajustes contra el tipo del flujo y, si procede, contra las etapas y el catálogo de la organización. */
export async function resolveTriggerConfig(
  organizationId: string,
  triggerType: string,
  raw: unknown,
  current?: Record<string, unknown> | null
): Promise<Record<string, unknown> | null> {
  if (!(FLOW_TRIGGER_TYPES as readonly string[]).includes(triggerType)) {
    throw new AutomationError("unsupported_trigger", 422, `El disparador «${triggerType}» aún no está disponible`);
  }
  const parsed = parseTriggerConfigFor(triggerType as FlowTriggerType, raw);
  if (!parsed.ok) throw new AutomationError("invalid_trigger_config", 422, parsed.message);
  await assertStageOwned(organizationId, parsed.value);
  if (triggerType === "ad_referral") await assertAdScopeOwned(organizationId, parsed.value, current);
  // `tag_added` con etiqueta: debe ser de ESTA organización (nunca se guarda una referencia ajena).
  if (triggerType === "tag_added" && typeof parsed.value?.tagId === "string") {
    const tagId = parsed.value.tagId;
    if (!(await existingTagIds(organizationId, [tagId])).has(tagId)) {
      throw new AutomationError("tag_not_found", 422, "La etiqueta elegida no existe");
    }
  }
  return parsed.value;
}

/* ─── Flujos ─── */

export async function listFlows(organizationId: string) {
  const f = schema.automationFlow;
  const rows = await getDb()
    .select({
      id: f.id,
      name: f.name,
      triggerType: f.triggerType,
      active: f.active,
      editorMode: f.editorMode,
      createdAt: f.createdAt,
      triggerConfig: f.triggerConfig,
      // Nombres calificados a mano: dentro de la subconsulta Drizzle pinta las columnas SIN tabla y
      // `flow_id = id` compararía el paso consigo mismo (siempre 0).
      stepCount: sql<number>`(select count(*)::int from "automation_step" as "s" where "s"."flow_id" = "automation_flow"."id")`,
    })
    .from(f)
    .where(scoped(f.organizationId, organizationId))
    .orderBy(desc(f.createdAt), asc(f.id));
  // 047: el disparador de anuncio con los nombres vivos del catálogo (la config cruda no sale en la lista).
  const summaries = await adTriggerSummaries(organizationId, rows);
  return rows.map(({ triggerConfig: _config, ...r }) => ({ ...r, triggerSummary: summaries.get(r.id) ?? null }));
}

export async function createFlow(organizationId: string, input: FlowCreateInput) {
  const triggerConfig = await resolveTriggerConfig(organizationId, input.triggerType, input.triggerConfig);
  const [row] = await getDb()
    .insert(schema.automationFlow)
    .values({
      id: newId("automationFlow"),
      organizationId,
      name: input.name,
      triggerType: input.triggerType,
      triggerConfig,
      // Nace apagado: sin pasos no hay nada que ejecutar. Encenderlo exige al menos uno (`updateFlow`).
      active: false,
      // En el lienzo desde el inicio: sin pasos (no hay entrada) y con el disparador en su sitio de siempre.
      ...(input.editorMode === "canvas" ? { editorMode: "canvas" as const, entryStepId: null, viewport: { trigger: autoLayout([], [], null).trigger } } : {}),
    })
    .returning();
  return withSummary(organizationId, serializeFlow(row!));
}

export async function getFlow(organizationId: string, id: string) {
  const flow = await loadFlow(organizationId, id);
  const s = schema.automationStep;
  const steps = await getDb()
    .select()
    .from(s)
    .where(scoped(s.organizationId, organizationId, eq(s.flowId, id)))
    .orderBy(...stepOrder());
  return { flow: await withSummary(organizationId, serializeFlow(flow)), steps: steps.map((st, i) => serializeStep(st, i + 1)) };
}

export async function updateFlow(organizationId: string, id: string, patch: FlowPatchInput) {
  const flow = await loadFlow(organizationId, id);
  // `updated_at` es la revisión de la DEFINICIÓN del flujo (el control optimista del lienzo la compara): encender o
  // apagar no la edita y no debe dejar «vieja» una copia abierta del lienzo. Renombrar tampoco: el nombre no es parte
  // del grafo, y renombrar desde el lienzo no debe provocar un 409 al guardar el grafo.
  const set: Partial<typeof schema.automationFlow.$inferInsert> = patch.triggerConfig !== undefined ? { updatedAt: new Date() } : {};

  if (patch.name !== undefined) set.name = patch.name;
  if (patch.holdAgent !== undefined) set.holdAgent = patch.holdAgent;
  if (patch.triggerConfig !== undefined) {
    set.triggerConfig = await resolveTriggerConfig(organizationId, flow.triggerType, patch.triggerConfig, flow.triggerConfig as Record<string, unknown> | null);
  }
  if (patch.active !== undefined) {
    // Encender un flujo vacío no hace nada y confunde: se pide al menos un paso.
    if (patch.active && !flow.active && (await countSteps(organizationId, id)) === 0) {
      throw new AutomationError("flow_without_steps", 409, "Agrega al menos un paso antes de encender el flujo");
    }
    // Límite del plan: cuántos flujos pueden estar encendidos a la vez (sin límite si el plan no lo fija).
    if (patch.active && !flow.active) {
      const limit = activeFlowLimitOf((await getOrganizationContext(organizationId))?.plan.features);
      if (limit !== null) {
        const f = schema.automationFlow;
        const [{ n } = { n: 0 }] = await getDb()
          .select({ n: sql<number>`count(*)::int` })
          .from(f)
          .where(scoped(f.organizationId, organizationId, eq(f.active, true)));
        if (!canActivateFlow(limit, n)) throw new AutomationError("plan_flow_limit", 409, flowLimitMessage(limit));
      }
    }
    // Ni plantillas sin aprobar ni variables que saldrían vacías: WhatsApp rechazaría el envío cliente por cliente.
    if (patch.active && !flow.active) {
      const ready = await flowReadiness(organizationId, id);
      if (ready.blocks.length > 0) throw new AutomationError("flow_not_ready", 422, ready.blocks.join(" "));
    }
    set.active = patch.active;
  }

  // Nada que cambiar (p. ej. encender una opción ya encendida): se devuelve el flujo tal cual.
  if (Object.keys(set).length === 0) return withSummary(organizationId, serializeFlow(flow));
  const f = schema.automationFlow;
  const [row] = await getDb()
    .update(f)
    .set(set)
    .where(scoped(f.organizationId, organizationId, eq(f.id, id)))
    .returning();
  if (!row) throw notFound();
  return withSummary(organizationId, serializeFlow(row));
}

/**
 * Duplica un flujo: la copia nace PAUSADA (nunca empieza a escribir a nadie sin que se revise), con el mismo disparador, modo
 * de edición, pasos, conexiones y configuraciones, y un nombre único («Nombre (copia)», «Nombre (copia 2)»…). Lo que NO se
 * copia es lo que pasó: ejecuciones, cola e historial. Todo en una transacción: o queda la copia entera o nada.
 *
 * El flujo de origen se bloquea (`FOR UPDATE`) mientras se copia: dos copias simultáneas del mismo flujo se serializan y la
 * segunda ve el nombre de la primera. Un flujo de otra organización responde 404 como si no existiera.
 */
export async function cloneFlow(organizationId: string, sourceId: string) {
  const f = schema.automationFlow;
  const s = schema.automationStep;
  const e = schema.automationEdge;
  const createdId = await getDb().transaction(async (tx) => {
    const [source] = await tx
      .select()
      .from(f)
      .where(scoped(f.organizationId, organizationId, eq(f.id, sourceId)))
      .for("update");
    if (!source) throw notFound();

    const [steps, edges, names] = await Promise.all([
      tx.select().from(s).where(scoped(s.organizationId, organizationId, eq(s.flowId, sourceId))),
      tx.select().from(e).where(scoped(e.organizationId, organizationId, eq(e.flowId, sourceId))),
      tx.select({ name: f.name }).from(f).where(scoped(f.organizationId, organizationId)),
    ]);

    const flowId = newId("automationFlow");
    const idMap = new Map(steps.map((st) => [st.id, newId("automationStep")]));
    await tx.insert(f).values({
      id: flowId,
      organizationId,
      name: nextCopyName(source.name, names.map((n) => n.name)),
      triggerType: source.triggerType,
      triggerConfig: source.triggerConfig,
      // Pausada, siempre: encenderla es una decisión de quien revisa la copia.
      active: false,
      holdAgent: source.holdAgent,
      editorMode: source.editorMode,
      // La entrada apunta a un paso (clave foránea): se fija DESPUÉS de insertar los pasos, abajo.
      entryStepId: null,
      viewport: source.viewport,
    });
    if (steps.length > 0) {
      await tx.insert(s).values(
        steps.map((st) => ({
          id: idMap.get(st.id)!,
          organizationId,
          flowId,
          stepType: st.stepType,
          config: st.config,
          positionX: st.positionX,
          positionY: st.positionY,
        }))
      );
    }
    const entry = source.entryStepId ? idMap.get(source.entryStepId) : undefined;
    if (entry) await tx.update(f).set({ entryStepId: entry }).where(scoped(f.organizationId, organizationId, eq(f.id, flowId)));
    if (source.editorMode === "canvas") {
      // Las conexiones dibujadas, con los ids nuevos. Una arista cuyo extremo no se copió (no debería existir) se omite.
      const rows = edges
        .filter((x) => idMap.has(x.sourceStepId) && idMap.has(x.targetStepId))
        .map((x) => ({
          id: newId("automationEdge"),
          organizationId,
          flowId,
          sourceStepId: idMap.get(x.sourceStepId)!,
          targetStepId: idMap.get(x.targetStepId)!,
          sourceHandle: x.sourceHandle,
        }));
      if (rows.length > 0) await tx.insert(e).values(rows);
    } else {
      // En el Modo Simple las conexiones se derivan de la lista: se recompilan, como al crear cualquier paso.
      await syncEdges(organizationId, flowId, tx);
    }
    return flowId;
  });
  const [row] = await getDb()
    .select()
    .from(f)
    .where(scoped(f.organizationId, organizationId, eq(f.id, createdId)))
    .limit(1);
  return withSummary(organizationId, serializeFlow(row!));
}

/** Borra el flujo; sus pasos, su cola y su historial se van por la cascada de la base. */
export async function deleteFlow(organizationId: string, id: string): Promise<void> {
  const f = schema.automationFlow;
  const gone = await getDb()
    .delete(f)
    .where(scoped(f.organizationId, organizationId, eq(f.id, id)))
    .returning({ id: f.id });
  if (gone.length === 0) throw notFound();
}

/* ─── Pasos ─── */

/**
 * Reglas de plataforma de los pasos del Paso 3. El `switch` no cabe en una lista (varias salidas): solo en el lienzo. El
 * bloque de código exige la bandera de plataforma (apagada por defecto) y tiene tope por flujo.
 */
export function assertStepAllowed(stepType: string, opts: { canvas: boolean }) {
  if (stepType === "switch" && !opts.canvas) {
    throw new AutomationError("switch_requires_canvas", 422, "El Switch tiene varias salidas: solo se puede usar en el Modo Visual.");
  }
  if (stepType === "end_flow" && !opts.canvas) {
    throw new AutomationError("end_flow_requires_canvas", 422, "«Terminar flujo» cierra una rama dibujada: solo se puede usar en el Modo Visual.");
  }
  if (stepType === "code_js" && !codeJsEnabled()) {
    throw new AutomationError("code_js_disabled", 422, "El bloque de código no está activado en esta instancia.");
  }
}

export async function createStep(organizationId: string, flowId: string, input: StepCreateInput) {
  const flow = await loadFlow(organizationId, flowId);
  assertSimpleMode(flow);
  assertStepAllowed(input.stepType, { canvas: false });
  if (input.stepType === "code_js" && (await countStepsOfType(organizationId, flowId, "code_js")) >= CODE_JS_MAX_PER_FLOW) {
    throw new AutomationError("too_many_code_nodes", 409, `Un flujo admite hasta ${CODE_JS_MAX_PER_FLOW} bloques de código`);
  }
  if ((await countSteps(organizationId, flowId)) >= MAX_STEPS_PER_FLOW) {
    throw new AutomationError("too_many_steps", 409, `Un flujo admite hasta ${MAX_STEPS_PER_FLOW} pasos`);
  }
  await assertTemplateOwned(organizationId, input.config as Record<string, unknown>);
  if (input.stepType === "condition") assertConditionFitsFlow(flow.triggerType, input.config as Record<string, unknown>);
  await assertRefsOwned(organizationId, input.config as Record<string, unknown>);
  // El paso y las aristas del flujo cambian juntos: el grafo nunca queda desfasado de la lista.
  const row = await getDb().transaction(async (tx) => {
    const [created] = await tx
      .insert(schema.automationStep)
      .values({
        id: newId("automationStep"),
        organizationId,
        flowId,
        stepType: input.stepType,
        config: input.config,
        positionX: input.positionX,
        positionY: input.positionY,
      })
      .returning();
    await syncEdges(organizationId, flowId, tx);
    return created;
  });
  return serializeStep(row!);
}

export async function updateStep(
  organizationId: string,
  flowId: string,
  stepId: string,
  patch: StepPatchInput
) {
  const flow = await loadFlow(organizationId, flowId);
  assertSimpleMode(flow);
  const s = schema.automationStep;
  const [step] = await getDb()
    .select()
    .from(s)
    .where(scoped(s.organizationId, organizationId, eq(s.flowId, flowId), eq(s.id, stepId)))
    .limit(1);
  if (!step) throw new AutomationError("not_found", 404, "El paso no existe");

  const set: Partial<typeof schema.automationStep.$inferInsert> = {};
  if (patch.config !== undefined) {
    if (!(STEP_TYPES as readonly string[]).includes(step.stepType)) {
      throw new AutomationError("unsupported_step", 422, `El paso «${step.stepType}» aún no se puede editar`);
    }
    const parsed = parseStepConfig(step.stepType as StepType, patch.config);
    if (!parsed.ok) throw new AutomationError("invalid_step_config", 422, parsed.message);
    await assertTemplateOwned(organizationId, parsed.value);
    if (step.stepType === "condition") assertConditionFitsFlow(flow.triggerType, parsed.value);
    await assertRefsOwned(organizationId, parsed.value);
    set.config = parsed.value;
  }
  if (patch.positionX !== undefined) set.positionX = patch.positionX;
  if (patch.positionY !== undefined) set.positionY = patch.positionY;

  const row = await getDb().transaction(async (tx) => {
    const [updated] = await tx
      .update(s)
      .set(set)
      .where(scoped(s.organizationId, organizationId, eq(s.flowId, flowId), eq(s.id, stepId)))
      .returning();
    // Cambiar la configuración (ramas de una condición, «si ya pasó») o la posición cambia las aristas.
    if (updated) await syncEdges(organizationId, flowId, tx);
    return updated;
  });
  if (!row) throw new AutomationError("not_found", 404, "El paso no existe");
  return serializeStep(row);
}

/**
 * Borra un paso. Su cola pendiente se va con él (cascada) y su historial se conserva con `step_id`
 * en NULL. Un flujo encendido que se queda sin pasos se apaga, para no quedar activo sin hacer nada.
 */
export async function deleteStep(organizationId: string, flowId: string, stepId: string): Promise<void> {
  const flow = await loadFlow(organizationId, flowId);
  assertSimpleMode(flow);
  const s = schema.automationStep;
  const gone = await getDb().transaction(async (tx) => {
    // Las ejecuciones que estaban en este paso se cancelan: sin su tarea (se va con el paso) quedarían
    // «en curso» para siempre.
    const r = schema.automationRun;
    await tx
      .update(r)
      .set({ status: "cancelled", waitingFor: null, endedAt: new Date() })
      .where(
        scoped(r.organizationId, organizationId, eq(r.flowId, flowId), eq(r.currentStepId, stepId), inArray(r.status, ["running", "waiting"]))
      );
    const deleted = await tx
      .delete(s)
      .where(scoped(s.organizationId, organizationId, eq(s.flowId, flowId), eq(s.id, stepId)))
      .returning({ id: s.id });
    // Las aristas del paso se van por la cascada; las de los demás se recompilan sin él.
    if (deleted.length > 0) await syncEdges(organizationId, flowId, tx);
    return deleted;
  });
  if (gone.length === 0) throw new AutomationError("not_found", 404, "El paso no existe");

  if (flow.active && (await countSteps(organizationId, flowId)) === 0) {
    const f = schema.automationFlow;
    await getDb()
      .update(f)
      .set({ active: false, updatedAt: new Date() })
      .where(scoped(f.organizationId, organizationId, eq(f.id, flowId)));
  }
}
