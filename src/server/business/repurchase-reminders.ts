import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { renderVars } from "@/lib/automation";
import { describeVariableGaps } from "@/lib/automation-reach";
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

/**
 * Ciclo de recompra — Paso 2: recordatorios con traza y frenos.
 *
 * El envío NO es un camino aparte: arranca un flujo MANUAL encendido (el que el negocio armó) con `enqueueFirstStep`,
 * igual que el rescate de cumpleaños. Por eso hereda los controles del motor [V]: baja del contacto, tope de mensajes
 * por contacto, ventana de 24 h de Meta (fuera de ella solo sale una plantilla), saldo de monedas, solo chats reales y
 * reintentos. Encima, aquí [I]:
 *  - la audiencia se RECALCULA en el servidor con el mismo cálculo del Panel y la misma definición de visita (Paso 1):
 *    la lista que mande la pantalla solo acota, nunca agrega a nadie;
 *  - una fila de `repurchase_reminder` por cliente y AUSENCIA (misma última visita), reclamada ANTES de encolar y
 *    soltada si el encolado falla: no hay doble recordatorio aunque coincidan el botón y el automático;
 *  - enfriamiento entre recordatorios (`cooldownDays`), la baja se comprueba antes de reclamar y el automático solo
 *    recuerda a «Ya les toca» (o también «Por vencer» si el negocio lo pide);
 *  - sin flujo (o sin módulo de Automatizaciones), «Recordar» sigue siendo el enlace de WhatsApp, pero YA no es ciego:
 *    el servidor valida las mismas reglas, lo registra (`wa_link`, «opened») y entrega la URL.
 * El resultado final del envío vive en el historial del motor (`automation_run` con la llave `repurchase:AAAA-MM-DD`).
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

/** Guarda los ajustes. El flujo debe existir y ser de disparador «Manual» (404 / 422). */
export async function saveRepurchaseSettings(organizationId: string, input: RepurchaseSettings): Promise<RepurchaseSettings> {
  if (input.flowId) {
    const f = schema.automationFlow;
    const [flow] = await getDb()
      .select({ triggerType: f.triggerType })
      .from(f)
      .where(scoped(f.organizationId, organizationId, eq(f.id, input.flowId)))
      .limit(1);
    if (!flow) throw new AutomationError("not_found", 404, "El flujo no existe");
    if (flow.triggerType !== "manual") {
      throw new AutomationError("not_manual_flow", 422, "El recordatorio se envía con un flujo de disparador «Manual»");
    }
  }
  const t = schema.repurchaseSettings;
  const values = { ...input, updatedAt: new Date() };
  await getDb()
    .insert(t)
    .values({ id: newId("repurchaseSettings"), organizationId, ...values })
    .onConflictDoUpdate({ target: t.organizationId, set: values });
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
  previous: PreviousReminder[];
};

export type ReminderAudience = { today: string; cooldownDays: number; includeSoon: boolean; clients: ReminderCandidate[] };

const CHUNK = 500;
const chunks = <T>(xs: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
  return out;
};

/** Recordatorios ya registrados de estos contactos, con su día en la zona del negocio. */
async function previousReminders(organizationId: string, contactIds: readonly string[], timezone: string) {
  const r = schema.repurchaseReminder;
  const byContact = new Map<string, (PreviousReminder & { channel: ReminderChannel })[]>();
  for (const ids of chunks(contactIds)) {
    const rows = await getDb()
      .select({ contactId: r.contactId, lastVisit: r.lastVisit, channel: r.channel, createdAt: r.createdAt })
      .from(r)
      .where(scoped(r.organizationId, organizationId, inArray(r.contactId, ids)));
    for (const x of rows) {
      const list = byContact.get(x.contactId) ?? [];
      list.push({ day: todayInTz(x.createdAt, timezone), lastVisit: x.lastVisit, channel: x.channel });
      byContact.set(x.contactId, list);
    }
  }
  return byContact;
}

/** Baja y chat real de WhatsApp de estos contactos (el Laboratorio no cuenta como chat). */
async function contactReach(organizationId: string, contactIds: readonly string[]) {
  const c = schema.contact;
  const out = new Map<string, { optedOut: boolean; reachable: boolean }>();
  for (const ids of chunks(contactIds)) {
    const rows = await getDb()
      .select({
        id: c.id,
        optedOut: sql<boolean>`(${c.optedOutAt} is not null)`,
        // Columna calificada a mano: en una consulta de UNA tabla Drizzle escribe `"id"` a secas y apuntaría a `conversation.id`.
        reachable: sql<boolean>`exists (select 1 from ${schema.conversation} cv where cv.contact_id = "contact"."id" and cv.organization_id = ${organizationId} and cv.channel = 'whatsapp' and cv.is_test = false)`,
      })
      .from(c)
      .where(scoped(c.organizationId, organizationId, inArray(c.id, ids)));
    for (const x of rows) out.set(x.id, { optedOut: x.optedOut, reachable: x.reachable });
  }
  return out;
}

/** El cálculo del Panel, de HOY: a quién le toca (o ya casi), con su ciclo, su baja, su chat y lo que ya se le recordó. */
async function dbAudience(organizationId: string, now: Date): Promise<ReminderAudience> {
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
  /** Reclama el registro de la ausencia; `false` si ya estaba. */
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
  async claim(row) {
    const rows = await getDb()
      .insert(schema.repurchaseReminder)
      .values({ id: newId("repurchaseReminder"), ...row })
      .onConflictDoNothing({
        target: [schema.repurchaseReminder.organizationId, schema.repurchaseReminder.contactId, schema.repurchaseReminder.lastVisit],
      })
      .returning({ id: schema.repurchaseReminder.id });
    return rows.length > 0;
  },
  async release(input) {
    const r = schema.repurchaseReminder;
    await getDb()
      .delete(r)
      .where(scoped(r.organizationId, input.organizationId, and(eq(r.contactId, input.contactId), eq(r.lastVisit, input.lastVisit))));
  },
  async enqueue(input) {
    return dbTriggerStore.enqueueFirstStep({
      organizationId: input.organizationId,
      flowId: input.flowId,
      contactId: input.contactId,
      scheduledFor: new Date(),
      dedupeKey: repurchaseDedupeKey(input.lastVisit),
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
 * es manual, está apagado o su plantilla quedaría con un valor vacío. Un fallo con UN cliente no frena a los demás.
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
  | { channel: "wa_link"; url: string }
  | { channel: "none"; reason: ReminderSkipReason | "no_phone" };

/**
 * El botón «Recordar» de UN cliente. Con un flujo elegido (y el módulo de Automatizaciones) sale por el motor; sin
 * flujo, abre WhatsApp con el mensaje pero pasando por las mismas reglas (baja, enfriamiento, misma ausencia) y dejando
 * el registro. Un flujo elegido que está apagado NO cae al enlace en silencio: avisa (409) para que se arregle.
 */
export async function remindContact(
  input: { organizationId: string; contactId: string; userId: string | null; now?: Date },
  deps: ReminderDeps = dbReminderDeps,
  engineOn: () => boolean = automationsEnabled
): Promise<RemindOneResult> {
  const settings = await getRepurchaseSettings(input.organizationId);
  const flow = settings.flowId && engineOn() ? await deps.loadFlow(input.organizationId, settings.flowId) : null;
  if (flow && settings.flowId) {
    const r = await launchRepurchaseReminders(
      { organizationId: input.organizationId, flowId: settings.flowId, contactIds: [input.contactId], triggeredBy: input.userId, source: "manual", ...(input.now ? { now: input.now } : {}) },
      deps
    );
    if (r.enqueued > 0) return { channel: "engine", queued: true, flowId: settings.flowId };
    return { channel: "none", reason: r.skipped[0]?.reason ?? "error" };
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
  return claimed ? { channel: "wa_link", url } : { channel: "none", reason: "same_episode" };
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
  const today = todayInTz(ctx.now ?? new Date(), ctx.timezone);
  const settings = await getRepurchaseSettings(organizationId);
  const ids = dto.reminders.list.map((c) => c.id);
  const previous: Awaited<ReturnType<typeof previousReminders>> = ids.length
    ? await previousReminders(organizationId, ids, ctx.timezone)
    : new Map();
  const annotated = dto.reminders.list.map((c) => {
    const prev = previous.get(c.id) ?? [];
    const last = [...prev].sort((a, b) => (a.day < b.day ? 1 : -1))[0];
    const holding =
      prev.some((p) => p.lastVisit === c.lastVisit) || prev.some((p) => daysBetween(p.day, today) < settings.cooldownDays);
    return { ...c, reminder: last ? { day: last.day, channel: last.channel, holding } : null };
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
};

export const dbAutoDeps: AutoDeps = {
  getSettings: getRepurchaseSettings,
  timezone: businessTimezone,
  claimDay: claimAutoRunDay,
  releaseDay: releaseAutoRunDay,
  launch: launchRepurchaseReminders,
  alert: raiseAutoNotFiredAlert,
};

export type AutoRepurchaseResult =
  | { status: "off" | "no_flow" | "before_hour" | "already_ran" }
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
