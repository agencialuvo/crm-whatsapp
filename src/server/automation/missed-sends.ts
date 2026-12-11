import { and, eq, gte, inArray, like, sql } from "drizzle-orm";
import {
  BIRTHDAY_TARGET_KEY,
  BIRTHDAY_VALID_UNTIL_KEY,
  birthdayDedupeKey,
  birthdayTargetDate,
  parseTriggerConfig,
  readBirthdayContext,
  readBirthdayValidUntil,
  readLoyaltyContext,
  readSaleContext,
  readVars,
  renderVars,
} from "@/lib/automation";
import { birthdayValidUntilISO } from "@/lib/automation-dates";
import { OPEN_CHAT_KEY, type SendPlan } from "@/lib/automation-reach";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  MISSED_BLOCK_TEXT,
  MISSED_MAX_PER_SEND,
  decideMissedSend,
  missedItemId,
  resendDedupeKey,
  type MissedKind,
  type MissedSendDto,
} from "@/lib/missed-sends";
import { birthdayRescueDedupeKey, inClosingWindow, rescuePeriodOf } from "@/lib/salon/birthday-campaign";
import {
  ALERT_REASON_ACTION,
  ALERT_REASON_LABEL,
  alertReasonOfSkip,
  buildBirthdayRunContext,
  classifyFailure,
  collectFailureAlerts,
  type AlertReason,
} from "@/lib/salon/birthday-rescue";
import { todayInTz } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { dbTriggerStore } from "@/server/automation/trigger-store";
import { gapsOf, loadFlowTemplateSteps, type FlowTemplateStep } from "@/server/automation/variable-check";
import { greetingMisses, monitorRuns, monitorSends } from "@/server/business/birthday-monitor";
import { dbRescueDeps } from "@/server/business/birthday-rescue";

/**
 * Automatizaciones — «Envíos pendientes»: la lista de lo que una automatización NO entregó y el botón «Enviar ahora».
 * Las reglas viven en `lib/missed-sends.ts`; esto junta los datos y encola.
 *
 * Qué entra: saludos de cumpleaños del mes que no salieron (omitidos o que fallaron), rescates del mes que fallaron y
 * flujos por anuncio que fallaron en los últimos 7 días. Nada se reenvía solo: solo con «Enviar ahora», y el servidor
 * vuelve a calcular todo al enviar (la lista de la pantalla solo dice cuáles; nunca agrega a nadie ni salta un candado).
 * El envío pasa por el motor (`enqueueFirstStep`), así que hereda la baja, el tope, la ventana de 24 h, las monedas y
 * la apertura del chat solo con plantilla aprobada.
 */

const AD_LOOKBACK_DAYS = 7;
const AD_KEY_PREFIX = "ad_referral:";

type Raw = {
  kind: MissedKind;
  flowId: string;
  contactId: string;
  /** La llave del disparo original. */
  key: string;
  reason: AlertReason;
  date: string | null;
  /** Ya hubo una ejecución con la llave original (el reenvío usa otra llave). */
  hadRun: boolean;
  /** El contexto con que se reenvía (el anuncio y su servicio, por ejemplo). */
  context: Record<string, unknown>;
};

type Internal = { dto: MissedSendDto; raw: Raw; openChat: boolean };

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function birthdaySendDate(year: number, month: number, day: number, offset: number): string {
  return addDays(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, offset);
}

async function collect(organizationId: string, today: string, timezone: string, now: Date, flowId?: string): Promise<Raw[]> {
  const db = getDb();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const period = rescuePeriodOf(today);
  const greetKey = birthdayDedupeKey(year);
  const rescueKey = birthdayRescueDedupeKey(period);
  const out: Raw[] = [];

  const f = schema.automationFlow;
  const bdayFlows = await db
    .select({ id: f.id, triggerConfig: f.triggerConfig })
    .from(f)
    .where(scoped(f.organizationId, organizationId, eq(f.triggerType, "birthday")));
  const offsetOf = new Map(bdayFlows.map((x) => [x.id, parseTriggerConfig(x.triggerConfig).daysOffset ?? 0]));

  // 1. Saludos que ya tocaban y no entraron a la cola (días anteriores del mes).
  for (const m of await greetingMisses(organizationId, today, timezone)) {
    out.push({ kind: "greeting", flowId: m.flowId, contactId: m.contactId, key: greetKey, reason: m.reason, date: m.sendDate, hadRun: false, context: {} });
  }

  // 2. Los omitidos de HOY (todavía se pueden enviar, p. ej. si se agregó el número o se encendió la opción después del barrido).
  const l = schema.automationExecutionLog;
  const c = schema.contact;
  const r = schema.automationRun;
  const todaySkips = await db
    .select({ flowId: l.flowId, contactId: l.contactId, reason: sql<string | null>`${l.metadata}->>'reason'`, day: c.birthdayDay, month: c.birthdayMonth })
    .from(l)
    .innerJoin(c, and(eq(c.id, l.contactId), eq(c.organizationId, organizationId)))
    .where(scoped(l.organizationId, organizationId, eq(l.status, "skipped"), eq(l.skipKey, greetKey)));
  const started = new Set(
    (
      await db
        .select({ flowId: r.flowId, contactId: r.contactId })
        .from(r)
        .where(scoped(r.organizationId, organizationId, eq(r.dedupeKey, greetKey)))
    ).map((x) => `${x.flowId}|${x.contactId}`)
  );
  for (const s of todaySkips) {
    if (!s.contactId || !s.day || !s.month) continue;
    const offset = offsetOf.get(s.flowId);
    if (offset === undefined) continue;
    if (birthdaySendDate(year, s.month, s.day, offset) !== today) continue;
    if (started.has(`${s.flowId}|${s.contactId}`)) continue;
    const reason = alertReasonOfSkip(s.reason);
    if (!reason) continue; // la baja
    out.push({ kind: "greeting", flowId: s.flowId, contactId: s.contactId, key: greetKey, reason, date: today, hadRun: false, context: {} });
  }

  // 3. Saludos y rescates del mes que fallaron.
  const keys = [greetKey, rescueKey];
  const [sends, runs] = await Promise.all([monitorSends(organizationId, month, keys), monitorRuns(organizationId, month, keys)]);
  const failures = collectFailureAlerts({ sends, runs });
  if (failures.length > 0) {
    const ids = [...new Set(failures.flatMap((g) => g.contactIds))];
    const bdays = new Map(
      (
        await db
          .select({ id: c.id, day: c.birthdayDay, month: c.birthdayMonth })
          .from(c)
          .where(scoped(c.organizationId, organizationId, inArray(c.id, ids)))
      ).map((x) => [x.id, x])
    );
    for (const g of failures) {
      g.contactIds.forEach((contactId, i) => {
        const reason = g.reasons[i] ?? "send_error";
        if (g.kind === "rescue_failed") {
          out.push({ kind: "rescue", flowId: g.flowId, contactId, key: rescueKey, reason, date: null, hadRun: true, context: {} });
          return;
        }
        const b = bdays.get(contactId);
        const offset = offsetOf.get(g.flowId) ?? 0;
        const date = b?.day && b.month ? birthdaySendDate(year, b.month, b.day, offset) : null;
        out.push({ kind: "greeting", flowId: g.flowId, contactId, key: greetKey, reason, date, hadRun: true, context: {} });
      });
    }
  }

  // 4. Flujos por anuncio que fallaron (Combo Fresh): los últimos días, sin otra ejecución que sí haya llegado.
  const since = new Date(now.getTime() - AD_LOOKBACK_DAYS * 86_400_000);
  const adRuns = await db
    .select({
      id: r.id,
      flowId: r.flowId,
      contactId: r.contactId,
      key: r.dedupeKey,
      status: r.status,
      context: r.context,
      startedAt: r.startedAt,
      error: sql<string | null>`(select q.error from ${schema.automationQueue} q where q.run_id = ${r.id} and q.organization_id = ${organizationId} and q.status in ('failed', 'cancelled') order by q.created_at desc limit 1)`,
    })
    .from(r)
    .where(scoped(r.organizationId, organizationId, like(r.dedupeKey, `${AD_KEY_PREFIX}%`), gte(r.startedAt, since)));
  const delivered = new Set(adRuns.filter((x) => x.status === "completed").map((x) => `${x.flowId}|${x.contactId}`));
  for (const x of adRuns) {
    if (x.status !== "failed" && x.status !== "cancelled") continue;
    if (x.key.endsWith(":reenvio")) continue;
    if (delivered.has(`${x.flowId}|${x.contactId}`)) continue;
    const reason = classifyFailure({ runStatus: x.status, error: x.error });
    if (!reason) continue;
    const ctx = { ...((x.context as Record<string, unknown> | null) ?? {}) };
    delete ctx[OPEN_CHAT_KEY];
    out.push({ kind: "ad", flowId: x.flowId, contactId: x.contactId, key: x.key, reason, date: todayInTz(x.startedAt, timezone), hadRun: true, context: ctx });
  }

  const unique = new Map<string, Raw>();
  for (const item of out) {
    if (flowId && item.flowId !== flowId) continue;
    const id = missedItemId(item.kind, item.flowId, item.contactId, item.key);
    if (!unique.has(id)) unique.set(id, item);
  }
  return [...unique.values()];
}

function willSendLabel(plan: SendPlan, steps: readonly FlowTemplateStep[]): string {
  if (!plan.first) return "Nada (el flujo no envía mensajes)";
  if (plan.first.kind === "text") return "Texto libre";
  if (plan.first.kind === "media") return "Imagen, video o PDF";
  const step = steps.find((s) => s.stepId === plan.first!.stepId);
  return step ? `Plantilla «${step.templateName}»` : "Plantilla";
}

async function build(organizationId: string, opts: { flowId?: string; now: Date }): Promise<Internal[]> {
  const timezone = await businessTimezone(organizationId);
  const today = todayInTz(opts.now, timezone);
  const raws = await collect(organizationId, today, timezone, opts.now, opts.flowId);
  if (raws.length === 0) return [];
  const db = getDb();

  const flowIds = [...new Set(raws.map((x) => x.flowId))];
  const contactIds = [...new Set(raws.map((x) => x.contactId))];
  const f = schema.automationFlow;
  const c = schema.contact;
  const cv = schema.conversation;
  const r = schema.automationRun;
  const [flows, contacts, chats, resent] = await Promise.all([
    db
      .select({ id: f.id, name: f.name, active: f.active, triggerConfig: f.triggerConfig })
      .from(f)
      .where(scoped(f.organizationId, organizationId, inArray(f.id, flowIds))),
    db
      .select({
        id: c.id,
        name: c.name,
        phone: c.phone,
        waIdentity: c.waIdentity,
        optedOut: sql<boolean>`${c.optedOutAt} is not null`,
      })
      .from(c)
      .where(scoped(c.organizationId, organizationId, inArray(c.id, contactIds))),
    db
      .select({ contactId: cv.contactId, isTest: cv.isTest, lastInboundAt: cv.lastInboundAt })
      .from(cv)
      .where(scoped(cv.organizationId, organizationId, inArray(cv.contactId, contactIds), eq(cv.channel, "whatsapp"))),
    db
      .select({ flowId: r.flowId, contactId: r.contactId, key: r.dedupeKey })
      .from(r)
      .where(scoped(r.organizationId, organizationId, inArray(r.flowId, flowIds), like(r.dedupeKey, "%:reenvio"))),
  ]);
  const flowById = new Map(flows.map((x) => [x.id, x]));
  const contactById = new Map(contacts.map((x) => [x.id, x]));
  const testContacts = new Set(chats.filter((x) => x.isTest).map((x) => x.contactId));
  const chatOf = new Map(chats.filter((x) => !x.isTest).map((x) => [x.contactId, x]));
  const resentSet = new Set(resent.map((x) => `${x.flowId}|${x.contactId}|${x.key}`));

  const plans = new Map<string, SendPlan>();
  const steps = new Map<string, FlowTemplateStep[]>();
  for (const id of flowIds) {
    if (!flowById.has(id)) continue;
    const [plan, st] = await Promise.all([dbTriggerStore.sendPlan!(organizationId, id), loadFlowTemplateSteps(organizationId, id)]);
    plans.set(id, plan);
    steps.set(id, st);
  }

  // El rescate: las reglas de hoy (ventana, beneficio, % de Caja y a quién ya no le hace falta).
  let rescue: Awaited<ReturnType<typeof dbRescueDeps.audience>> | null = null;
  if (raws.some((x) => x.kind === "rescue")) rescue = await dbRescueDeps.audience(organizationId, opts.now);
  const rescueClients = new Map((rescue?.clients ?? []).map((x) => [x.id, x]));

  const out: Internal[] = [];
  for (const raw of raws) {
    const flow = flowById.get(raw.flowId);
    const contact = contactById.get(raw.contactId);
    if (!flow || !contact || testContacts.has(raw.contactId)) continue; // nada del Laboratorio
    const plan = plans.get(raw.flowId)!;
    const flowSteps = steps.get(raw.flowId) ?? [];
    const chat = chatOf.get(raw.contactId) ?? null;

    let context = raw.context;
    let rescueOpen = false;
    let rescueNotNeeded = false;
    if (raw.kind === "rescue" && rescue) {
      const client = rescueClients.get(raw.contactId);
      rescueOpen = inClosingWindow(rescue.today, rescue.windowDays) && raw.key === birthdayRescueDedupeKey(rescuePeriodOf(rescue.today));
      rescueNotNeeded = !!client?.rescueBlock && ["converted", "booked", "recent_visit"].includes(client.rescueBlock);
      context = {
        source: "birthday_rescue",
        period: rescuePeriodOf(rescue.today),
        birthday: buildBirthdayRunContext({ today: rescue.today, birthdayDay: client?.day ?? null, benefit: rescue.benefit, percent: rescue.percent ?? null }),
      };
    }
    // Un saludo reenviado a mano lleva la misma vigencia que el automático: el cierre del mes del CUMPLEAÑOS (y el margen del flujo).
    if (raw.kind === "greeting" && raw.date && !context[BIRTHDAY_TARGET_KEY]) {
      const cfg = parseTriggerConfig(flow.triggerConfig);
      const target = birthdayTargetDate(raw.date, cfg.daysOffset);
      const until = birthdayValidUntilISO(target, cfg);
      context = { ...context, [BIRTHDAY_TARGET_KEY]: target, ...(until ? { [BIRTHDAY_VALID_UNTIL_KEY]: until } : {}) };
    }
    const servicio = typeof context.serviceName === "string" ? context.serviceName : typeof context.comboName === "string" ? context.comboName : null;
    const render = (raw: string) =>
      renderVars(raw, {
        name: contact.name,
        dates: { today },
        servicio,
        vars: readVars(context),
        loyalty: readLoyaltyContext(context),
        sale: readSaleContext(context),
        birthday: readBirthdayContext(context),
        birthdayValidUntil: readBirthdayValidUntil(context),
      });
    const variableGaps = gapsOf(flowSteps, render).reduce((n, g) => n + g.gaps.length, 0);
    const resendKey = raw.hadRun ? resendDedupeKey(raw.key) : raw.key;
    const decision = decideMissedSend({
      kind: raw.kind,
      today,
      sendDate: raw.date,
      rescueOpen,
      rescueNotNeeded,
      alreadySent: raw.hadRun && resentSet.has(`${raw.flowId}|${raw.contactId}|${resendKey}`),
      flowActive: flow.active,
      optedOut: !!contact.optedOut,
      hasChat: !!chat,
      canOpenChat: !!contact.phone?.trim() || (!!contact.waIdentity && !contact.waIdentity.startsWith("bsuid:")),
      plan,
      lastInboundAt: chat?.lastInboundAt ?? null,
      now: opts.now,
      variableGaps,
    });
    const id = missedItemId(raw.kind, raw.flowId, raw.contactId, raw.key);
    out.push({
      raw: { ...raw, context },
      openChat: decision.ok && decision.openChat,
      dto: {
        id,
        kind: raw.kind,
        flowId: raw.flowId,
        flowName: flow.name,
        contactId: raw.contactId,
        contactName: contact.name,
        phone: contact.phone ?? null,
        reason: ALERT_REASON_LABEL[raw.reason],
        action: ALERT_REASON_ACTION[raw.reason] ?? null,
        date: raw.date,
        willSend: willSendLabel(plan, flowSteps),
        opensChat: decision.ok && decision.openChat,
        block: decision.ok ? null : decision.block,
        blockText: decision.ok ? null : MISSED_BLOCK_TEXT[decision.block],
      },
    });
  }
  // Primero lo que se puede enviar; luego por fecha, la más reciente arriba.
  return out.sort((a, b) => Number(!!a.dto.block) - Number(!!b.dto.block) || (b.dto.date ?? "").localeCompare(a.dto.date ?? ""));
}

export async function listMissedSends(organizationId: string, opts: { flowId?: string; now?: Date } = {}): Promise<MissedSendDto[]> {
  return (await build(organizationId, { flowId: opts.flowId, now: opts.now ?? new Date() })).map((x) => x.dto);
}

export type MissedSendResult = {
  sent: { id: string; contactName: string }[];
  /** No se enviaron, con el motivo (ya no se puede, ya se envió, ya no está en la lista). */
  skipped: { id: string; reason: string }[];
};

/**
 * «Enviar ahora» de los pendientes elegidos. Recalcula la lista en el servidor y solo encola los que HOY se pueden
 * enviar; cada pendiente se envía una vez (la llave del reenvío es única por flujo, cliente y disparo original).
 */
export async function sendMissedNow(
  organizationId: string,
  ids: readonly string[],
  userId: string | null,
  now: Date = new Date()
): Promise<MissedSendResult> {
  const wanted = [...new Set(ids)].slice(0, MISSED_MAX_PER_SEND);
  const items = new Map((await build(organizationId, { now })).map((x) => [x.dto.id, x]));
  const result: MissedSendResult = { sent: [], skipped: [] };
  for (const id of wanted) {
    const item = items.get(id);
    if (!item) {
      result.skipped.push({ id, reason: "Ya no está pendiente." });
      continue;
    }
    if (item.dto.block) {
      result.skipped.push({ id, reason: item.dto.blockText ?? "No se puede enviar." });
      continue;
    }
    const { raw } = item;
    try {
      const started = await dbTriggerStore.enqueueFirstStep({
        organizationId,
        flowId: raw.flowId,
        contactId: raw.contactId,
        scheduledFor: now,
        dedupeKey: raw.hadRun ? resendDedupeKey(raw.key) : raw.key,
        context: {
          ...raw.context,
          resendOf: raw.key,
          resentBy: userId,
          ...(item.openChat ? { [OPEN_CHAT_KEY]: true } : {}),
        },
      });
      if (started) result.sent.push({ id, contactName: item.dto.contactName });
      else result.skipped.push({ id, reason: MISSED_BLOCK_TEXT.already_sent });
    } catch (err) {
      console.error(`[automatizaciones] no se pudo reenviar ${id}:`, err);
      result.skipped.push({ id, reason: "No se pudo encolar; inténtalo de nuevo." });
    }
  }
  return result;
}
