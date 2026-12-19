import { and, asc, eq, inArray, isNull, like, ne, or, sql } from "drizzle-orm";
import { renderVars } from "@/lib/automation";
import { chatlessReadiness, describeVariableGaps, OPEN_CHAT_KEY, openingSendProblem, type SendPlan } from "@/lib/automation-reach";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { computeRepurchase, MAX_REMINDER_LIST, type RemindConfigDto, type RepurchaseDto } from "@/lib/salon/insights";
import {
  buildRepurchaseRunContext,
  autoNotFiredCopy,
  decideReminder,
  REMINDER_AUTO_MAX_PER_RUN,
  REMINDER_MAX_PER_LAUNCH,
  reminderLinkUrl,
  repurchaseDedupeKey,
  REPURCHASE_SETTINGS_DEFAULTS,
  type PreviousReminder,
  type ReminderChannel,
  type ReminderOrigin,
  type ReminderOutcome,
  type ReminderSkip,
  type RepurchaseSettings,
} from "@/lib/salon/repurchase-reminder";
import { daysBetween } from "@/lib/salon/visits";
import { todayInTz } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { AutomationError } from "@/server/automation/http";
import { automationsEnabled } from "@/server/automation/flag";
import { dbTriggerStore } from "@/server/automation/trigger-store";
import { flowTemplateGaps, type FlowTemplateGap } from "@/server/automation/variable-check";
import { claimBirthdayAlert, hourInTz } from "@/server/business/birthday-monitor";
import { notify } from "@/server/notifications/service";
import { loadCycleClients } from "@/server/business/visits";
import { reconcileRepurchaseReminders } from "@/server/business/repurchase-reconcile";
import { enforceModuleAccess, UpgradeRequiredError } from "@/server/business/saas-guard";

/**
 * Ciclo de recompra — Paso 2: recordatorios con traza y frenos.
 *
 * El envío NO es un camino aparte: arranca un flujo MANUAL encendido (el que el negocio armó) con `enqueueFirstStep`,
 * igual que el rescate de cumpleaños. Por eso hereda los controles del motor [V]: baja del contacto, tope de mensajes
 * por contacto, ventana de 24 h de Meta (fuera de ella solo sale una plantilla), saldo de monedas, nada del Laboratorio
 * y reintentos. A quien no tiene chat se le abre con su número solo si TODO el flujo son plantillas aprobadas
 * (`context.openChat`, como en el cumpleaños). Encima, aquí [I]:
 *  - la audiencia se RECALCULA en el servidor con el mismo cálculo del Panel y la misma definición de visita (Paso 1):
 *    la lista que mande la pantalla solo acota, nunca agrega a nadie;
 *  - una fila de `repurchase_reminder` por cliente y AUSENCIA (misma última visita), reclamada ANTES de encolar y
 *    soltada si el encolado falla: no hay doble recordatorio aunque coincidan el botón y el automático;
 *  - enfriamiento entre recordatorios (`cooldownDays`), la baja se comprueba antes de reclamar y el automático solo
 *    recuerda a «Ya les toca» (o también «Por vencer» si el negocio lo pide);
 *  - si el flujo no puede abrir el chat de un cliente sin chat, «Recordar» ofrece el enlace de WhatsApp;
 *  - sin flujo (o sin módulo de Automatizaciones), «Recordar» sigue siendo el enlace de WhatsApp, pero YA no es ciego:
 *    el servidor valida las mismas reglas, lo registra (`wa_link`, «opened») y entrega la URL.
 * El resultado final del envío vive en el historial del motor (`automation_run` con la llave `repurchase:AAAA-MM-DD`);
 * `repurchase-reconcile.ts` lo trae al registro: lo que no salió queda `failed` y no bloquea.
 */

/* ------------------------------ ajustes ------------------------------ */

export async function getRepurchaseSettings(organizationId: string): Promise<RepurchaseSettings & { lastAutoRunOn: string | null }> {
  const t = schema.repurchaseSettings;
  const [row] = await getDb()
    .select({
      autoEnabled: t.autoEnabled,
      flowId: t.flowId,
      cooldownDays: t.cooldownDays,
      includeSoon: t.includeSoon,
      sendHour: t.sendHour,
      lastAutoRunOn: t.lastAutoRunOn,
    })
    .from(t)
    .where(scoped(t.organizationId, organizationId))
    .limit(1);
  return row ?? { ...REPURCHASE_SETTINGS_DEFAULTS, lastAutoRunOn: null };
}

/** El primer mensaje de cada rama debe ser una plantilla aprobada: a quien lleva semanas sin venir no le llega otra cosa. */
async function assertOpensWithTemplate(
  organizationId: string,
  flowId: string,
  sendPlan: (organizationId: string, flowId: string) => Promise<SendPlan>
): Promise<SendPlan> {
  const plan = await sendPlan(organizationId, flowId);
  const problem = openingSendProblem(plan);
  if (problem) throw new AutomationError("template_required", 422, problem);
  return plan;
}

const dbSendPlan = (organizationId: string, flowId: string) => dbTriggerStore.sendPlan!(organizationId, flowId);

/** Lo que guardar los ajustes necesita del exterior (inyectable para probarlo sin base de datos). */
export type SaveSettingsDeps = {
  loadFlow: (organizationId: string, flowId: string) => Promise<{ triggerType: string } | null>;
  current: (organizationId: string) => Promise<RepurchaseSettings>;
  sendPlan: (organizationId: string, flowId: string) => Promise<SendPlan>;
  persist: (organizationId: string, input: RepurchaseSettings) => Promise<void>;
};

const dbSaveDeps: SaveSettingsDeps = {
  loadFlow: (organizationId, flowId) => dbReminderDeps.loadFlow(organizationId, flowId),
  current: getRepurchaseSettings,
  sendPlan: dbSendPlan,
  async persist(organizationId, input) {
    const t = schema.repurchaseSettings;
    const values = { ...input, updatedAt: new Date() };
    await getDb()
      .insert(t)
      .values({ id: newId("repurchaseSettings"), organizationId, ...values })
      .onConflictDoUpdate({ target: t.organizationId, set: values });
  },
};

/**
 * Guarda los ajustes. El flujo debe existir, ser de disparador «Manual» y abrir con una plantilla aprobada (404 / 422).
 * La plantilla se exige al ELEGIR el flujo o con el automático encendido: así siempre se puede apagar el automático.
 */
export async function saveRepurchaseSettings(
  organizationId: string,
  input: RepurchaseSettings,
  deps: SaveSettingsDeps = dbSaveDeps
): Promise<RepurchaseSettings> {
  if (input.flowId) {
    const flow = await deps.loadFlow(organizationId, input.flowId);
    if (!flow) throw new AutomationError("not_found", 404, "El flujo no existe");
    if (flow.triggerType !== "manual") {
      throw new AutomationError("not_manual_flow", 422, "El recordatorio se envía con un flujo de disparador «Manual»");
    }
    if (input.autoEnabled || (await deps.current(organizationId)).flowId !== input.flowId) {
      await assertOpensWithTemplate(organizationId, input.flowId, deps.sendPlan);
    }
  }
  await deps.persist(organizationId, input);
  return input;
}

/** Flujos MANUALES encendidos con que pueden salir los recordatorios. */
export async function listReminderFlows(organizationId: string): Promise<{ id: string; name: string }[]> {
  const f = schema.automationFlow;
  return getDb()
    .select({ id: f.id, name: f.name })
    .from(f)
    .where(scoped(f.organizationId, organizationId, and(eq(f.triggerType, "manual"), eq(f.active, true))))
    .orderBy(asc(f.name));
}

/* ------------------------------ audiencia ------------------------------ */

export type ReminderCandidate = {
  id: string;
  name: string;
  phone: string | null;
  status: "soon" | "due";
  daysSince: number;
  cycleDays: number;
  cycleSource: "own" | "group" | "global";
  lastVisit: string;
  optedOut: boolean;
  reachable: boolean;
  /** Sin ningún chat, pero con un número al que abrírselo. */
  canOpenChat: boolean;
  previous: PreviousReminder[];
};

export type ReminderAudience = { today: string; cooldownDays: number; includeSoon: boolean; clients: ReminderCandidate[] };

const CHUNK = 500;
const chunks = <T>(xs: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
  return out;
};

/** Ejecuciones del motor por ausencia (`contacto|última visita`), de cualquier flujo. */
async function runAttempts(organizationId: string, rows: readonly { contactId: string; lastVisit: string }[]) {
  const out = new Map<string, number>();
  if (rows.length === 0) return out;
  const run = schema.automationRun;
  for (const ids of chunks([...new Set(rows.map((x) => x.contactId))])) {
    const found = await getDb()
      .select({ contactId: run.contactId, dedupeKey: run.dedupeKey })
      .from(run)
      .where(scoped(run.organizationId, organizationId, and(inArray(run.contactId, ids), like(run.dedupeKey, "repurchase:%"))));
    for (const x of found) {
      const key = `${x.contactId}|${x.dedupeKey.split(":")[1]}`;
      out.set(key, (out.get(key) ?? 0) + 1);
    }
  }
  return out;
}

/** Recordatorios ya registrados de estos contactos, con su día en la zona del negocio. */
async function previousReminders(organizationId: string, contactIds: readonly string[], timezone: string) {
  const r = schema.repurchaseReminder;
  const byContact = new Map<string, (PreviousReminder & { channel: ReminderChannel; outcome: ReminderOutcome })[]>();
  for (const ids of chunks(contactIds)) {
    const rows = await getDb()
      .select({ contactId: r.contactId, lastVisit: r.lastVisit, channel: r.channel, outcome: r.outcome, createdAt: r.createdAt })
      .from(r)
      .where(scoped(r.organizationId, organizationId, inArray(r.contactId, ids)));
    const attempts = await runAttempts(organizationId, rows.filter((x) => x.outcome === "failed"));
    for (const x of rows) {
      const list = byContact.get(x.contactId) ?? [];
      list.push({
        day: todayInTz(x.createdAt, timezone),
        lastVisit: x.lastVisit,
        channel: x.channel,
        outcome: x.outcome,
        failed: x.outcome === "failed",
        attempts: attempts.get(`${x.contactId}|${x.lastVisit}`) ?? 0,
      });
      byContact.set(x.contactId, list);
    }
  }
  return byContact;
}

/** Baja y chat real de WhatsApp de estos contactos (el Laboratorio no cuenta como chat). */
async function contactReach(organizationId: string, contactIds: readonly string[]) {
  const c = schema.contact;
  const out = new Map<string, { optedOut: boolean; reachable: boolean; canOpenChat: boolean }>();
  for (const ids of chunks(contactIds)) {
    const rows = await getDb()
      .select({
        id: c.id,
        optedOut: sql<boolean>`(${c.optedOutAt} is not null)`,
        // Columna calificada a mano: en una consulta de UNA tabla Drizzle escribe `"id"` a secas y apuntaría a `conversation.id`.
        reachable: sql<boolean>`exists (select 1 from ${schema.conversation} cv where cv.contact_id = "contact"."id" and cv.organization_id = ${organizationId} and cv.channel = 'whatsapp' and cv.is_test = false)`,
        // Un contacto tiene un solo chat real: si ya tiene uno (de otro canal o del Laboratorio) no se le abre otro. Con
        // `:` la identidad no es un teléfono (`bsuid:`, `ig:`, `fb:`, `tt:`).
        canOpenChat: sql<boolean>`(coalesce(${c.phone}, '') <> '' or ${c.waIdentity} not like '%:%') and not exists (select 1 from ${schema.conversation} cv where cv.contact_id = "contact"."id" and cv.organization_id = ${organizationId})`,
      })
      .from(c)
      .where(scoped(c.organizationId, organizationId, inArray(c.id, ids)));
    for (const x of rows) out.set(x.id, { optedOut: x.optedOut, reachable: x.reachable, canOpenChat: x.canOpenChat });
  }
  return out;
}

/** El cálculo del Panel, de HOY: a quién le toca (o ya casi), con su ciclo, su baja, su chat y lo que ya se le recordó. */
async function dbAudience(organizationId: string, now: Date): Promise<ReminderAudience> {
  await reconcileRepurchaseReminders(organizationId, now);
  const timezone = await businessTimezone(organizationId);
  const today = todayInTz(now, timezone);
  const settings = await getRepurchaseSettings(organizationId);
  const clients = await loadCycleClients(organizationId, { timezone, before: new Date(now.getTime() + 86_400_000), now });
  const dto = computeRepurchase(clients, today, undefined, Number.POSITIVE_INFINITY);
  const base = { today, cooldownDays: settings.cooldownDays, includeSoon: settings.includeSoon };
  if (!dto.reliable || dto.reminders.list.length === 0) return { ...base, clients: [] };
  const ids = dto.reminders.list.map((c) => c.id);
  const [reach, previous] = await Promise.all([contactReach(organizationId, ids), previousReminders(organizationId, ids, timezone)]);
  return {
    ...base,
    clients: dto.reminders.list.map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.phone,
      status: c.status,
      daysSince: c.daysSince,
      cycleDays: c.cycleDays,
      cycleSource: c.cycleSource,
      lastVisit: c.lastVisit,
      optedOut: reach.get(c.id)?.optedOut ?? false,
      reachable: reach.get(c.id)?.reachable ?? false,
      canOpenChat: reach.get(c.id)?.canOpenChat ?? false,
      previous: previous.get(c.id) ?? [],
    })),
  };
}

/* ------------------------------ lanzamiento por el motor ------------------------------ */

export type ReminderRow = {
  organizationId: string;
  contactId: string;
  lastVisit: string;
  status: "soon" | "due";
  cycleDays: number;
  cycleSource: "own" | "group" | "global";
  daysSince: number;
  channel: ReminderChannel;
  origin: ReminderOrigin;
  outcome: ReminderOutcome;
  flowId: string | null;
  userId: string | null;
};

export type ReminderDeps = {
  loadFlow(organizationId: string, flowId: string): Promise<{ id: string; triggerType: string; active: boolean } | null>;
  audience(organizationId: string, now: Date): Promise<ReminderAudience>;
  templateGaps?(organizationId: string, flowId: string, render: (raw: string) => string): Promise<FlowTemplateGap[]>;
  sendPlan?(organizationId: string, flowId: string): Promise<SendPlan>;
  /** Reclama el registro de la ausencia; `false` si ya estaba (uno `failed` se vuelve a reclamar). */
  claim(row: ReminderRow): Promise<boolean>;
  release(input: { organizationId: string; contactId: string; lastVisit: string }): Promise<void>;
  /** Encola la ejecución; `false` si ya existía una con esa llave para ese flujo. */
  enqueue(input: {
    organizationId: string;
    flowId: string;
    contactId: string;
    lastVisit: string;
    context: Record<string, unknown>;
  }): Promise<boolean>;
  now(): Date;
};

export const dbReminderDeps: ReminderDeps = {
  async loadFlow(organizationId, flowId) {
    const f = schema.automationFlow;
    const [row] = await getDb()
      .select({ id: f.id, triggerType: f.triggerType, active: f.active })
      .from(f)
      .where(scoped(f.organizationId, organizationId, eq(f.id, flowId)))
      .limit(1);
    return row ?? null;
  },
  audience: dbAudience,
  templateGaps: flowTemplateGaps,
  sendPlan: dbSendPlan,
  async claim(row) {
    const t = schema.repurchaseReminder;
    const values = { ...row, createdAt: new Date() };
    const rows = await getDb()
      .insert(t)
      .values({ id: newId("repurchaseReminder"), ...values })
      // Atómico: solo un intento fallido se puede volver a reclamar.
      .onConflictDoUpdate({
        target: [t.organizationId, t.contactId, t.lastVisit],
        set: values,
        setWhere: eq(t.outcome, "failed"),
      })
      .returning({ id: t.id });
    return rows.length > 0;
  },
  async release(input) {
    const r = schema.repurchaseReminder;
    await getDb()
      .delete(r)
      .where(scoped(r.organizationId, input.organizationId, and(eq(r.contactId, input.contactId), eq(r.lastVisit, input.lastVisit))));
  },
  async enqueue(input) {
    const attempts = await runAttempts(input.organizationId, [input]);
    return dbTriggerStore.enqueueFirstStep({
      organizationId: input.organizationId,
      flowId: input.flowId,
      contactId: input.contactId,
      scheduledFor: new Date(),
      dedupeKey: repurchaseDedupeKey(input.lastVisit, (attempts.get(`${input.contactId}|${input.lastVisit}`) ?? 0) + 1),
      context: input.context,
    });
  },
  now: () => new Date(),
};

export type ReminderSkipReason = ReminderSkip | "not_listed" | "error";

export type ReminderLaunchResult = {
  flowId: string;
  /** A cuántos se intentó (después de las reglas y el tope). */
  attempted: number;
  /** Ejecuciones creadas en el motor. */
  enqueued: number;
  skipped: { contactId: string; reason: ReminderSkipReason }[];
  /** Quedaron elegibles sin lanzar por el tope. */
  remaining: number;
};

/**
 * Lanza los recordatorios con un flujo manual. `contactIds` (opcional) acota; sin él, a todos los elegibles hasta el tope.
 * `triggeredBy` es quien lo pidió (`null` = el automático). Errores esperados (`AutomationError`): el flujo no existe, no
 * es manual, está apagado, no abre con una plantilla aprobada o su plantilla quedaría con un valor vacío. Un fallo con UN cliente no frena a los demás.
 */
export async function launchRepurchaseReminders(
  input: {
    organizationId: string;
    flowId: string;
    contactIds?: readonly string[];
    triggeredBy: string | null;
    source?: ReminderOrigin;
    now?: Date;
  },
  deps: ReminderDeps = dbReminderDeps
): Promise<ReminderLaunchResult> {
  const mode: ReminderOrigin = input.source ?? "manual";
  const flow = await deps.loadFlow(input.organizationId, input.flowId);
  if (!flow) throw new AutomationError("not_found", 404, "El flujo no existe");
  if (flow.triggerType !== "manual") {
    throw new AutomationError("not_manual_flow", 422, "El recordatorio se envía con un flujo de disparador «Manual»");
  }
  if (!flow.active) throw new AutomationError("flow_inactive", 409, "Enciende el flujo para poder enviar el recordatorio");

  const plan = deps.sendPlan ? await assertOpensWithTemplate(input.organizationId, flow.id, deps.sendPlan) : null;
  const flowOpensChat = plan !== null && chatlessReadiness(plan).ok;

  // Ninguna plantilla puede salir con un valor vacío (Meta la rechaza entera): se avisa ANTES de enviar.
  if (deps.templateGaps) {
    const sample = buildRepurchaseRunContext({ status: "due", daysSince: 30, cycleDays: 25, cycleSource: "own", lastVisit: "2026-01-01" });
    const gaps = await deps.templateGaps(input.organizationId, flow.id, (raw) => renderVars(raw, { name: "Cliente", repurchase: sample, dates: { today: (input.now ?? deps.now()).toISOString().slice(0, 10) } }));
    if (gaps.length > 0) {
      throw new AutomationError(
        "missing_variable",
        422,
        `${gaps.map((g) => describeVariableGaps(g.templateName, g.gaps)).join(" ")} Completa esa variable en el paso del flujo.`
      );
    }
  }

  const audience = await deps.audience(input.organizationId, input.now ?? deps.now());
  const skipped: ReminderLaunchResult["skipped"] = [];
  let candidates = audience.clients;
  if (input.contactIds) {
    const byId = new Map(audience.clients.map((c) => [c.id, c]));
    candidates = [];
    for (const id of new Set(input.contactIds)) {
      const c = byId.get(id);
      if (c) candidates.push(c);
      else skipped.push({ contactId: id, reason: "not_listed" });
    }
  }

  const eligible: ReminderCandidate[] = [];
  for (const c of candidates) {
    const d = decideReminder({
      status: c.status,
      mode,
      includeSoon: audience.includeSoon,
      optedOut: c.optedOut,
      reachable: c.reachable,
      viaEngine: true,
      canOpenChat: c.canOpenChat,
      flowOpensChat,
      lastVisit: c.lastVisit,
      today: audience.today,
      cooldownDays: audience.cooldownDays,
      previous: c.previous,
    });
    if (d.send) eligible.push(c);
    else skipped.push({ contactId: c.id, reason: d.reason });
  }
  const cap = mode === "auto" ? REMINDER_AUTO_MAX_PER_RUN : REMINDER_MAX_PER_LAUNCH;
  const batch = eligible.slice(0, cap);

  let enqueued = 0;
  for (const c of batch) {
    const base = { organizationId: input.organizationId, contactId: c.id, lastVisit: c.lastVisit };
    let claimed: boolean;
    try {
      claimed = await deps.claim({
        ...base,
        status: c.status,
        cycleDays: c.cycleDays,
        cycleSource: c.cycleSource,
        daysSince: c.daysSince,
        channel: "engine",
        origin: mode,
        outcome: "queued",
        flowId: flow.id,
        userId: input.triggeredBy,
      });
    } catch (err) {
      // Sin registro no se encola (no hay cómo garantizar «una vez por ausencia»): se omite y se sigue con los demás.
      console.error(`[recompra] no se pudo reclamar el recordatorio de ${c.id}:`, err);
      skipped.push({ contactId: c.id, reason: "error" });
      continue;
    }
    if (!claimed) {
      skipped.push({ contactId: c.id, reason: "same_episode" });
      continue;
    }
    try {
      const started = await deps.enqueue({
        ...base,
        flowId: flow.id,
        context: {
          source: "repurchase",
          mode,
          triggeredBy: input.triggeredBy ?? "auto",
          ...(c.reachable ? {} : { [OPEN_CHAT_KEY]: true }),
          repurchase: buildRepurchaseRunContext({
            status: c.status,
            daysSince: c.daysSince,
            cycleDays: c.cycleDays,
            cycleSource: c.cycleSource,
            lastVisit: c.lastVisit,
          }),
        },
      });
      if (started) enqueued += 1;
      // Ya había una ejecución de esta ausencia con este flujo: el registro queda (no se reenvía).
      else skipped.push({ contactId: c.id, reason: "same_episode" });
    } catch (err) {
      console.error(`[recompra] no se pudo encolar el recordatorio de ${c.id}:`, err);
      // Sin ejecución no hay recordatorio: se suelta el registro para poder reintentarlo.
      await deps.release(base).catch((e) => console.error("[recompra] no se pudo soltar el registro:", e));
      skipped.push({ contactId: c.id, reason: "error" });
    }
  }
  return { flowId: flow.id, attempted: batch.length, enqueued, skipped, remaining: eligible.length - batch.length };
}

/* ------------------------------ «Recordar» a un cliente ------------------------------ */

export type RemindOneResult =
  | { channel: "engine"; queued: true; flowId: string }
  /** `note`: por qué no salió por el flujo elegido. */
  | { channel: "wa_link"; url: string; note?: string }
  | { channel: "none"; reason: ReminderSkipReason };

/**
 * El botón «Recordar» de UN cliente. Con un flujo elegido (y el módulo de Automatizaciones) sale por el motor; sin
 * flujo, abre WhatsApp con el mensaje pero pasando por las mismas reglas (baja, enfriamiento, misma ausencia) y dejando
 * el registro. Un flujo elegido que está apagado NO cae al enlace en silencio: avisa (409) para que se arregle. Un cliente
 * sin chat al que el flujo no puede abrírselo sí recibe el enlace, diciéndolo.
 */
export async function remindContact(
  input: { organizationId: string; contactId: string; userId: string | null; now?: Date },
  deps: ReminderDeps = dbReminderDeps,
  engineOn: () => boolean = automationsEnabled,
  getSettings: typeof getRepurchaseSettings = getRepurchaseSettings
): Promise<RemindOneResult> {
  const settings = await getSettings(input.organizationId);
  let note: string | undefined;
  const flow = settings.flowId && engineOn() ? await deps.loadFlow(input.organizationId, settings.flowId) : null;
  if (flow && settings.flowId) {
    const r = await launchRepurchaseReminders(
      { organizationId: input.organizationId, flowId: settings.flowId, contactIds: [input.contactId], triggeredBy: input.userId, source: "manual", ...(input.now ? { now: input.now } : {}) },
      deps
    );
    if (r.enqueued > 0) return { channel: "engine", queued: true, flowId: settings.flowId };
    const reason = r.skipped[0]?.reason ?? "error";
    if (reason !== "no_chat") return { channel: "none", reason };
    note = "No tiene chat y tu flujo no puede abrirlo (no todos sus mensajes son plantillas aprobadas).";
  }

  // Respaldo con enlace: mismas reglas, sin exigir chat (se abre con su número), y queda registrado.
  const now = input.now ?? deps.now();
  const audience = await deps.audience(input.organizationId, now);
  const c = audience.clients.find((x) => x.id === input.contactId);
  if (!c) return { channel: "none", reason: "not_listed" };
  const d = decideReminder({
    status: c.status,
    mode: "manual",
    includeSoon: audience.includeSoon,
    optedOut: c.optedOut,
    reachable: c.reachable,
    viaEngine: false,
    lastVisit: c.lastVisit,
    today: audience.today,
    cooldownDays: audience.cooldownDays,
    previous: c.previous,
  });
  if (!d.send) return { channel: "none", reason: d.reason };
  const url = reminderLinkUrl(c.phone, c.name, c.daysSince);
  if (!url) return { channel: "none", reason: "no_phone" };
  const claimed = await deps.claim({
    organizationId: input.organizationId,
    contactId: c.id,
    lastVisit: c.lastVisit,
    status: c.status,
    cycleDays: c.cycleDays,
    cycleSource: c.cycleSource,
    daysSince: c.daysSince,
    channel: "wa_link",
    origin: "manual",
    outcome: "opened",
    flowId: null,
    userId: input.userId,
  });
  return claimed ? { channel: "wa_link", url, ...(note ? { note } : {}) } : { channel: "none", reason: "same_episode" };
}

/* ------------------------------ el Panel ------------------------------ */

/**
 * Agrega al ciclo del Panel lo que dependen del negocio: la configuración de los recordatorios y, en cada cliente de la
 * lista, si ya se le recordó (frenado). Los frenados pasan al final ANTES de recortar a 5: un cliente ya recordado no le
 * quita el lugar a uno al que todavía hay que escribirle.
 */
export async function annotateReminders(
  organizationId: string,
  dto: RepurchaseDto,
  ctx: { timezone: string; asOf: string; now?: Date }
): Promise<RepurchaseDto> {
  await reconcileRepurchaseReminders(organizationId, ctx.now ?? new Date());
  const today = todayInTz(ctx.now ?? new Date(), ctx.timezone);
  const settings = await getRepurchaseSettings(organizationId);
  const ids = dto.reminders.list.map((c) => c.id);
  const previous: Awaited<ReturnType<typeof previousReminders>> = ids.length
    ? await previousReminders(organizationId, ids, ctx.timezone)
    : new Map();
  const annotated = dto.reminders.list.map((c) => {
    const prev = previous.get(c.id) ?? [];
    const newest = (list: typeof prev) => [...list].sort((a, b) => (a.day < b.day ? 1 : -1))[0];
    const reminded = prev.filter((p) => !p.failed);
    // Un fallido solo se muestra si es de ESTA ausencia y no hay un recordatorio que sí valga.
    const last = newest(reminded) ?? newest(prev.filter((p) => p.lastVisit === c.lastVisit));
    const holding =
      reminded.some((p) => p.lastVisit === c.lastVisit) || reminded.some((p) => daysBetween(p.day, today) < settings.cooldownDays);
    return { ...c, reminder: last ? { day: last.day, channel: last.channel, holding, state: last.outcome } : null };
  });
  const ordered = [...annotated.filter((c) => !c.reminder?.holding), ...annotated.filter((c) => c.reminder?.holding)];

  let flowName: string | null = null;
  if (settings.flowId) {
    const f = schema.automationFlow;
    const [flow] = await getDb()
      .select({ name: f.name, triggerType: f.triggerType })
      .from(f)
      .where(scoped(f.organizationId, organizationId, eq(f.id, settings.flowId)))
      .limit(1);
    flowName = flow?.triggerType === "manual" ? flow.name : null;
  }
  const remind: RemindConfigDto = {
    engine: automationsEnabled(),
    flowId: flowName ? settings.flowId : null,
    flowName,
    autoEnabled: settings.autoEnabled,
    cooldownDays: settings.cooldownDays,
    remindable: ctx.asOf === today,
  };
  return { ...dto, remind, reminders: { ...dto.reminders, list: ordered.slice(0, MAX_REMINDER_LIST) } };
}

/* ------------------------------ el automático ------------------------------ */

async function claimAutoRunDay(organizationId: string, today: string): Promise<boolean> {
  const t = schema.repurchaseSettings;
  const rows = await getDb()
    .update(t)
    .set({ lastAutoRunOn: today, updatedAt: new Date() })
    .where(scoped(t.organizationId, organizationId, or(isNull(t.lastAutoRunOn), ne(t.lastAutoRunOn, today))))
    .returning({ id: t.id });
  return rows.length > 0;
}

/** Devuelve el día reclamado (solo si sigue siendo `today`): el siguiente barrido del mismo día vuelve a intentarlo. */
async function releaseAutoRunDay(organizationId: string, today: string, previous: string | null): Promise<void> {
  const t = schema.repurchaseSettings;
  await getDb()
    .update(t)
    .set({ lastAutoRunOn: previous, updatedAt: new Date() })
    .where(scoped(t.organizationId, organizationId, eq(t.lastAutoRunOn, today)));
}

/**
 * Avisa en la campanita que el automático no salió: UNA vez por día, flujo y motivo (la pasada se reintenta cada 30 min y
 * el aviso no se repite). Reusa el control `birthday_alert` (llave + cuenta; no necesita tabla propia). Nunca lanza.
 */
async function raiseAutoNotFiredAlert(organizationId: string, flowId: string | null, code: string, today: string): Promise<boolean> {
  try {
    if (!(await claimBirthdayAlert(organizationId, `repurchase_not_fired:${flowId ?? "-"}:${today}:${code}`, 1))) return false;
    const copy = autoNotFiredCopy(code);
    await notify(organizationId, { ...copy, category: "whatsapp", link: flowId ? `/automatizaciones/${flowId}` : "/panel" });
    return true;
  } catch (err) {
    console.warn(`[recompra] no pude registrar el aviso: ${err}`);
    return false;
  }
}

/** Lo que el automático necesita del exterior (inyectable para probar su lógica sin base de datos). */
export type AutoDeps = {
  getSettings: typeof getRepurchaseSettings;
  timezone: (organizationId: string) => Promise<string>;
  claimDay: typeof claimAutoRunDay;
  releaseDay: typeof releaseAutoRunDay;
  launch: typeof launchRepurchaseReminders;
  alert: typeof raiseAutoNotFiredAlert;
  planAllows: (organizationId: string) => Promise<boolean>;
};

/** El mismo candado de plan que las rutas (`finances`): un plan que no lo incluye no envía solo. */
export async function planAllowsReminders(organizationId: string): Promise<boolean> {
  try {
    await enforceModuleAccess(organizationId, "finances");
    return true;
  } catch (err) {
    if (err instanceof UpgradeRequiredError) return false;
    throw err;
  }
}

export const dbAutoDeps: AutoDeps = {
  getSettings: getRepurchaseSettings,
  timezone: businessTimezone,
  claimDay: claimAutoRunDay,
  releaseDay: releaseAutoRunDay,
  launch: launchRepurchaseReminders,
  alert: raiseAutoNotFiredAlert,
  planAllows: planAllowsReminders,
};

export type AutoRepurchaseResult =
  | { status: "off" | "no_flow" | "no_plan" | "before_hour" | "already_ran" }
  /** No salió (flujo apagado/borrado, valor vacío…): el día se libera y se reintenta en la siguiente pasada. */
  | { status: "not_fired"; reason: string }
  /** Salió una pasada; con `enqueued: 0` y `errors > 0` el día se libera (reintento), si no queda consumido. */
  | { status: "launched"; enqueued: number; errors: number; retry?: boolean };

/**
 * El recordatorio automático de una organización: encendido, con un flujo y desde la hora elegida, UNA pasada por día.
 * Cada pasada suma a quien recién le tocó; nadie recibe dos (misma ausencia) ni uno antes del enfriamiento.
 *
 * El día se RECLAMA antes de lanzar (dos barridos a la vez no lanzan dos veces) pero se LIBERA si la pasada no logró
 * encolar nada por una causa que se puede arreglar: el flujo está apagado o mal armado, el lanzamiento lanzó una
 * excepción (base caída…) o todos los intentos fallaron. Así el día no se pierde y el siguiente barrido (cada 30 min)
 * lo reintenta; reintentar es seguro porque cada cliente se reclama una sola vez por ausencia. Si no salió por
 * configuración, la campanita avisa una vez al día.
 */
export async function runAutoRepurchase(
  organizationId: string,
  now: Date = new Date(),
  deps: ReminderDeps = dbReminderDeps,
  auto: AutoDeps = dbAutoDeps
): Promise<AutoRepurchaseResult> {
  const settings = await auto.getSettings(organizationId);
  if (!settings.autoEnabled) return { status: "off" };
  if (!settings.flowId) return { status: "no_flow" };
  if (!(await auto.planAllows(organizationId))) return { status: "no_plan" };
  const timezone = await auto.timezone(organizationId);
  if (hourInTz(now, timezone) < settings.sendHour) return { status: "before_hour" };
  const today = todayInTz(now, timezone);
  if (!(await auto.claimDay(organizationId, today))) return { status: "already_ran" };
  const release = () =>
    auto.releaseDay(organizationId, today, settings.lastAutoRunOn).catch((e) => console.error("[recompra] no pude liberar el día:", e));
  try {
    const r = await auto.launch({ organizationId, flowId: settings.flowId, triggeredBy: null, source: "auto", now }, deps);
    const errors = r.skipped.filter((s) => s.reason === "error").length;
    if (r.enqueued === 0 && errors > 0) {
      await release();
      return { status: "launched", enqueued: 0, errors, retry: true };
    }
    return { status: "launched", enqueued: r.enqueued, errors };
  } catch (err) {
    await release();
    if (err instanceof AutomationError) {
      if (await auto.alert(organizationId, settings.flowId, err.code, today)) {
        console.error(`[recompra] el recordatorio automático de ${organizationId} no salió: ${err.code}`);
      }
      return { status: "not_fired", reason: err.code };
    }
    throw err;
  }
}

export type RepurchaseAutoRun = { organizations: number; enqueued: number };

/** Una pasada del automático para todas las organizaciones que lo tienen encendido. Nunca lanza. */
export async function runRepurchaseAuto(now: Date = new Date()): Promise<RepurchaseAutoRun> {
  const out: RepurchaseAutoRun = { organizations: 0, enqueued: 0 };
  let orgs: string[] = [];
  try {
    // Recorre organizaciones (como el barrido de disparadores): no es una lectura de datos de un negocio.
    const t = schema.repurchaseSettings;
    orgs = (await getDb().select({ id: t.organizationId }).from(t).where(eq(t.autoEnabled, true))).map((x) => x.id);
  } catch (err) {
    console.error("[recompra] el barrido no pudo listar organizaciones:", err);
    return out;
  }
  for (const organizationId of orgs) {
    out.organizations += 1;
    try {
      const r = await runAutoRepurchase(organizationId, now);
      if (r.status === "launched") out.enqueued += r.enqueued;
    } catch (err) {
      console.error(`[recompra] el barrido falló en ${organizationId}:`, err);
    }
  }
  return out;
}
