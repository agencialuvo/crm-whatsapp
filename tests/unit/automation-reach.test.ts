import { describe, expect, it, vi } from "vitest";
import { renderVars, adReferralEquivalentKeys } from "@/lib/automation";
import {
  analyzeSendPlan,
  chatlessReadiness,
  decideBirthdayReach,
  describeVariableGaps,
  firstSendFitsWindow,
  templateVariableGaps,
  type BirthdayCandidate,
  type PlanEdge,
  type PlanStep,
  type SendPlan,
} from "@/lib/automation-reach";
import { processRow, type Deps, type LogInput, type Row, type Target } from "@/server/automation/engine";
import { emitAutomationEvent } from "@/server/automation/events";
import { adWindowGate } from "@/server/automation/ad-referral";
import { runBirthdayTrigger } from "@/server/automation/triggers";
import type { EnqueueInput, FlowRef, SkipInput, TriggerStore } from "@/server/automation/trigger-store";
import { buildBirthdayRunContext } from "@/lib/salon/birthday-rescue";
import { launchBirthdayRescue, type RescueDeps } from "@/server/business/birthday-rescue";

/**
 * Los envíos que no salían en BROTHERS (diciembre 2026), con dobles y sin base de datos:
 *  1. Cumpleaños: el barrido ya no ignora a quien no tiene chat. Queda «omitido» con su motivo o, con «También a clientes
 *     sin chat», se le abre el chat con la plantilla aprobada. Previo y día a las 10:00 de Lima, cambio de mes y de año,
 *     sin duplicados, sin saludos atrasados al activar la opción y respetando las bajas.
 *  2. Combo Fresh: la re-evaluación tardía de un anuncio no arranca un flujo de texto libre con la ventana de 24 h
 *     cerrada (queda omitido), y no repite el flujo a quien ya lo recibió por el anuncio.
 *  3. Rescate: `{{descuento}}` toma el % de cumpleaños de Caja; sin él, el lanzamiento se frena antes de enviar.
 */

const LIMA = "America/Lima";
const tpl = (id: string, templateId: string, variables: string[] = ["{{name}}"]): PlanStep => ({
  id,
  stepType: "send_whatsapp",
  config: { templateId, variables },
});
const text = (id: string, content = "Hola {{name}}"): PlanStep => ({ id, stepType: "send_whatsapp", config: { content } });
const delay = (id: string, amount: number, unit: "seconds" | "minutes" | "hours" | "days"): PlanStep => ({
  id,
  stepType: "delay",
  config: { amount, unit },
});
const edge = (a: string, b: string, h = "default"): PlanEdge => ({ sourceStepId: a, targetStepId: b, sourceHandle: h });

describe("plan de envíos de un flujo", () => {
  it("la plantilla de cumpleaños de BROTHERS: un solo envío, plantilla aprobada → sirve sin chat", () => {
    const plan = analyzeSendPlan([tpl("s1", "tpl_dia")], [], "s1", (id) => id === "tpl_dia");
    expect(plan.first).toEqual({ stepId: "s1", kind: "template", delayMs: 0 });
    expect(chatlessReadiness(plan)).toEqual({ ok: true });
  });
  it("una plantilla sin aprobar, o cualquier texto libre en el flujo, no sirve para abrir el chat", () => {
    expect(chatlessReadiness(analyzeSendPlan([tpl("s1", "tpl_x")], [], "s1", () => false))).toMatchObject({ ok: false, reason: "needs_template" });
    const mixed = analyzeSendPlan([tpl("s1", "tpl_ok"), text("s2")], [edge("s1", "s2")], "s1", () => true);
    expect(chatlessReadiness(mixed)).toMatchObject({ ok: false });
    expect(chatlessReadiness(analyzeSendPlan([], [], null, () => true))).toMatchObject({ ok: false });
  });
  it("Combo Fresh: espera de 5 s y luego texto libre → primer envío de texto a los 5 s", () => {
    const plan = analyzeSendPlan([delay("d", 5, "seconds"), text("t")], [edge("d", "t")], "d", () => true);
    expect(plan.first).toEqual({ stepId: "t", kind: "text", delayMs: 5_000 });
  });
});

describe("ventana de 24 h de un disparo tardío (Combo Fresh, 25/11 18:44)", () => {
  const at = new Date("2026-11-25T23:44:00Z"); // 18:44 Lima
  const comboFresh: SendPlan = analyzeSendPlan([delay("d", 5, "seconds"), text("t")], [edge("d", "t")], "d", () => true);
  const hoursBefore = (h: number) => new Date(at.getTime() - h * 3_600_000);
  it.each([
    ["Daniel", 35.1, false],
    ["jhxf", 30.6, false],
    ["Marc", 28.7, false],
    ["Yisus", 25.4, false],
    ["Geanpier", 16.2, true],
    ["Jonathan", 7.2, true],
    ["SDG", 4.6, true],
  ])("%s (%s h sin escribir) → cabe: %s", (_n, h, fits) => {
    expect(firstSendFitsWindow(comboFresh, hoursBefore(h as number), at)).toBe(fits);
  });
  it("si faltan menos de 5 min para cerrar la ventana tampoco arranca; una plantilla siempre cabe", () => {
    expect(firstSendFitsWindow(comboFresh, hoursBefore(23.95), at)).toBe(false);
    const template = analyzeSendPlan([tpl("s", "t1")], [], "s", () => true);
    expect(firstSendFitsWindow(template, hoursBefore(200), at)).toBe(true);
    expect(firstSendFitsWindow(comboFresh, null, at)).toBe(false);
  });
});

describe("decideBirthdayReach", () => {
  const sendAt = new Date("2026-12-01T15:00:00Z"); // 10:00 Lima
  const ok = { ok: true } as const;
  const c = (over: Partial<BirthdayCandidate> = {}): BirthdayCandidate => ({ id: "ct", hasChat: false, optedOut: false, canOpenChat: true, consented: true, ...over });
  it("con chat → se encola como siempre (sin abrir nada)", () => {
    expect(decideBirthdayReach({ candidate: c({ hasChat: true }), reachWithoutChatSince: null, sendAt, readiness: ok })).toEqual({ action: "enqueue", openChat: false });
  });
  it("sin chat y la opción apagada → omitido «no_chat» (Alejandro, Santiago, salvador)", () => {
    expect(decideBirthdayReach({ candidate: c(), reachWithoutChatSince: null, sendAt, readiness: ok })).toEqual({ action: "skip", reason: "no_chat" });
  });
  it("sin chat y la opción encendida antes de la hora → se abre el chat", () => {
    const since = new Date("2026-11-30T12:00:00Z");
    expect(decideBirthdayReach({ candidate: c(), reachWithoutChatSince: since, sendAt, readiness: ok })).toEqual({ action: "enqueue", openChat: true });
  });
  it("activarla DESPUÉS de la hora del saludo no manda el saludo atrasado", () => {
    const since = new Date("2026-12-01T20:00:00Z"); // 15:00 Lima
    expect(decideBirthdayReach({ candidate: c(), reachWithoutChatSince: since, sendAt, readiness: ok })).toEqual({ action: "skip", reason: "enabled_after_send" });
  });
  it("las bajas se respetan siempre (con o sin chat)", () => {
    const since = new Date("2026-01-01T00:00:00Z");
    for (const hasChat of [true, false]) {
      expect(decideBirthdayReach({ candidate: c({ hasChat, optedOut: true }), reachWithoutChatSince: since, sendAt, readiness: ok })).toEqual({ action: "skip", reason: "opted_out" });
    }
  });
  it("sin número, o un flujo que no es solo de plantillas aprobadas → omitido", () => {
    const since = new Date("2026-01-01T00:00:00Z");
    expect(decideBirthdayReach({ candidate: c({ canOpenChat: false }), reachWithoutChatSince: since, sendAt, readiness: ok })).toMatchObject({ reason: "no_phone" });
    expect(decideBirthdayReach({ candidate: c(), reachWithoutChatSince: since, sendAt, readiness: { ok: false, reason: "needs_template" } })).toMatchObject({ reason: "needs_template" });
  });
  it("sin consentimiento registrado → omitido «no_consent», aunque la opción esté encendida y el flujo sea de plantillas", () => {
    const since = new Date("2026-01-01T00:00:00Z");
    expect(decideBirthdayReach({ candidate: c({ consented: false }), reachWithoutChatSince: since, sendAt, readiness: ok })).toEqual({ action: "skip", reason: "no_consent" });
    // A quien ya tiene chat no le cambia nada (por ahora no se le exige el consentimiento).
    expect(decideBirthdayReach({ candidate: c({ hasChat: true, consented: false }), reachWithoutChatSince: since, sendAt, readiness: ok })).toEqual({ action: "enqueue", openChat: false });
    // La baja gana al consentimiento.
    expect(decideBirthdayReach({ candidate: c({ optedOut: true }), reachWithoutChatSince: since, sendAt, readiness: ok })).toMatchObject({ reason: "opted_out" });
  });
});

/* ─── El barrido de cumpleaños con un almacén falso ─── */

type Person = { id: string; day: number; month: number; hasChat?: boolean; optedOut?: boolean; canOpenChat?: boolean; consented?: boolean };

function birthdayStore(flows: FlowRef[], people: Person[], plan: SendPlan) {
  const keys = new Set<string>();
  const enqueued: EnqueueInput[] = [];
  const skips = new Map<string, SkipInput>();
  const store = {
    listOrganizationIds: vi.fn(async () => ["org_1"]),
    activeFlows: vi.fn(async (_o: string, type: string) => (type === "birthday" ? flows : [])),
    timezone: vi.fn(async () => LIMA),
    birthdayContacts: vi.fn(async (_o: string, due: { day: number; month: number }[]) =>
      people
        .filter((p) => due.some((d) => d.day === p.day && d.month === p.month))
        .map((p) => ({ id: p.id, hasChat: p.hasChat ?? false, optedOut: p.optedOut ?? false, canOpenChat: p.canOpenChat ?? true, consented: p.consented ?? true }))
    ),
    hasRealConversation: vi.fn(async () => true),
    enqueueFirstStep: vi.fn(async (i: EnqueueInput) => {
      const k = [i.flowId, i.contactId, i.dedupeKey].join("|");
      if (keys.has(k)) return false;
      keys.add(k);
      enqueued.push(i);
      return true;
    }),
    cancelPendingForBooking: vi.fn(async () => 0),
    // Una línea por flujo, cliente y disparo (como el índice único); el motivo se actualiza.
    logSkip: vi.fn(async (s: SkipInput) => void skips.set([s.flowId, s.contactId, s.skipKey].join("|"), s)),
    sendPlan: vi.fn(async () => plan),
  } satisfies TriggerStore;
  return { store, enqueued, skips };
}

describe("runBirthdayTrigger — previo y día, con y sin chat (BROTHERS)", () => {
  const templatePlan = analyzeSendPlan([tpl("s1", "tpl_ok")], [], "s1", () => true);
  const since = new Date("2026-11-30T12:00:00Z"); // la opción se activó el 30/11 a las 07:00 de Lima
  const dia: FlowRef = { id: "aut_dia", organizationId: "org_1", triggerConfig: { hour: 10, daysOffset: 0 }, reachWithoutChatSince: since };
  const previo: FlowRef = { id: "aut_previo", organizationId: "org_1", triggerConfig: { hour: 10, daysOffset: -1 }, reachWithoutChatSince: since };
  const people: Person[] = [
    { id: "alejandro", day: 1, month: 12 },
    { id: "santiago", day: 3, month: 12 },
    { id: "salvador", day: 3, month: 12 },
    { id: "con_chat", day: 3, month: 12, hasChat: true },
    { id: "baja", day: 3, month: 12, optedOut: true },
    { id: "ano_nuevo", day: 1, month: 1 },
  ];

  it("el 30/11 a las 05:00 de Lima: el PREVIO del 1/12 (cambio de mes) sale ese día a las 10:00 de Lima", async () => {
    const { store, enqueued } = birthdayStore([dia, previo], people, templatePlan);
    await runBirthdayTrigger(new Date("2026-11-30T10:00:00Z"), store); // 05:00 Lima
    // La opción se activó a las 07:00 y el previo sale a las 10:00 → cuenta (aunque el barrido corra antes).
    expect(enqueued.map((e) => `${e.flowId}:${e.contactId}`)).toEqual(["aut_previo:alejandro"]);
    expect(enqueued[0]!.scheduledFor.toISOString()).toBe("2026-11-30T15:00:00.000Z");
    expect(enqueued[0]!.dedupeKey).toBe("birthday:2026");
    expect(enqueued[0]!.context).toEqual({ openChat: true });
  });

  it("el 1/12 el saludo del DÍA a Alejandro; el 2/12 el previo de Santiago y salvador (sin chat) y de quien tiene chat; la baja, omitida", async () => {
    const { store, enqueued, skips } = birthdayStore([dia, previo], people, templatePlan);
    await runBirthdayTrigger(new Date("2026-12-01T13:00:00Z"), store); // 08:00 Lima
    expect(enqueued.map((e) => `${e.flowId}:${e.contactId}`)).toEqual(["aut_dia:alejandro"]);
    expect(enqueued[0]!.scheduledFor.toISOString()).toBe("2026-12-01T15:00:00.000Z");
    const run = await runBirthdayTrigger(new Date("2026-12-02T13:00:00Z"), store);
    const second = enqueued.slice(1);
    expect(second.map((e) => `${e.flowId}:${e.contactId}`).sort()).toEqual(["aut_previo:con_chat", "aut_previo:salvador", "aut_previo:santiago"]);
    for (const e of second) expect(e.scheduledFor.toISOString()).toBe("2026-12-02T15:00:00.000Z");
    // Quien tiene chat no lleva `openChat`; quien no, sí.
    expect(enqueued.find((e) => e.contactId === "con_chat")!.context).toBeUndefined();
    expect(enqueued.find((e) => e.contactId === "santiago")!.context).toEqual({ openChat: true });
    expect(skips.get("aut_previo|baja|birthday:2026")).toMatchObject({ reason: "opted_out" });
    expect(run).toMatchObject({ enqueued: 3, skipped: 1 });
  });

  it("repetir el barrido (cada 30 min, o tras reiniciar la app) no duplica nada", async () => {
    const { store, enqueued } = birthdayStore([dia, previo], people, templatePlan);
    for (const at of ["2026-12-02T13:00:00Z", "2026-12-02T13:30:00Z", "2026-12-02T15:00:00Z", "2026-12-02T22:00:00Z"]) {
      await runBirthdayTrigger(new Date(at), store);
    }
    expect(enqueued).toHaveLength(3);
  });

  it("el 31/12 avisa del 1/1 con la llave del año SIGUIENTE (cambio de año)", async () => {
    const { store, enqueued } = birthdayStore([previo], people, templatePlan);
    await runBirthdayTrigger(new Date("2026-12-31T14:00:00Z"), store);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]).toMatchObject({ contactId: "ano_nuevo", dedupeKey: "birthday:2027" });
    expect(enqueued[0]!.scheduledFor.toISOString()).toBe("2026-12-31T15:00:00.000Z");
  });

  it("con la opción APAGADA, quien no tiene chat queda omitido con su motivo (antes desaparecía sin rastro)", async () => {
    const off = [{ ...dia, reachWithoutChatSince: null }, { ...previo, reachWithoutChatSince: null }];
    const { store, enqueued, skips } = birthdayStore(off, people, templatePlan);
    await runBirthdayTrigger(new Date("2026-12-01T13:00:00Z"), store);
    await runBirthdayTrigger(new Date("2026-12-02T13:00:00Z"), store);
    expect(enqueued.map((e) => e.contactId)).toEqual(["con_chat"]);
    expect([...skips.values()].map((s) => `${s.flowId}:${s.contactId}:${s.reason}`).sort()).toEqual([
      "aut_dia:alejandro:no_chat",
      "aut_previo:baja:opted_out",
      "aut_previo:salvador:no_chat",
      "aut_previo:santiago:no_chat",
    ]);
    expect([...skips.values()][0]!.detail).toMatchObject({ birthday: "2026-12-01", sendAt: "2026-12-01T15:00:00.000Z" });
  });

  it("activar la opción a las 15:00 del cumpleaños NO manda el saludo de las 10:00 de ese día", async () => {
    const lateOn = new Date("2026-12-01T20:00:00Z"); // 15:00 Lima
    const { store, enqueued, skips } = birthdayStore([{ ...dia, reachWithoutChatSince: lateOn }], people, templatePlan);
    await runBirthdayTrigger(new Date("2026-12-01T20:30:00Z"), store);
    expect(enqueued).toHaveLength(0);
    expect(skips.get("aut_dia|alejandro|birthday:2026")).toMatchObject({ reason: "enabled_after_send" });
    // Desde el día siguiente ya cuenta (el 3/12 cumplen Santiago y salvador).
    await runBirthdayTrigger(new Date("2026-12-03T13:00:00Z"), store);
    expect(enqueued.map((e) => e.contactId).sort()).toEqual(["con_chat", "salvador", "santiago"]);
  });

  it("un flujo con texto libre no abre chats: quien no tiene chat queda omitido «needs_template»", async () => {
    const textPlan = analyzeSendPlan([text("s1")], [], "s1", () => true);
    const { store, enqueued, skips } = birthdayStore([dia], people, textPlan);
    await runBirthdayTrigger(new Date("2026-12-01T13:00:00Z"), store);
    expect(enqueued).toHaveLength(0);
    expect(skips.get("aut_dia|alejandro|birthday:2026")).toMatchObject({ reason: "needs_template" });
    expect(store.sendPlan).toHaveBeenCalledTimes(1);
  });
});

/* ─── El motor: abrir el chat solo con plantilla aprobada ─── */

function engine(over: { stepConfig?: unknown; templateStatus?: string | null; context?: Record<string, unknown>; open?: Target | null } = {}) {
  const logs: LogInput[] = [];
  const opened: Target = { conversationId: "cv_new", channel: "whatsapp", isTest: false, lastInboundAt: null, contactName: "Alejandro" };
  const row: Row = { id: "que_1", organizationId: "org_1", flowId: "aut_dia", contactId: "alejandro", stepId: "s1", attempts: 1, maxAttempts: 5, bookingId: null, runId: "arn_1" };
  const deps = {
    now: () => new Date("2026-12-01T15:00:00Z"),
    loadStep: vi.fn(async () => ({ id: "s1", flowId: "aut_dia", stepType: "send_whatsapp", config: over.stepConfig ?? { templateId: "tpl_dia", variables: ["{{name}}"] } })),
    isFlowActive: vi.fn(async () => true),
    loadBooking: vi.fn(async () => null),
    flowTriggerType: vi.fn(async () => "birthday"),
    timezone: vi.fn(async () => LIMA),
    runStatus: vi.fn(async () => "running"),
    runContext: vi.fn(async () => over.context ?? { openChat: true }),
    contactFacts: vi.fn(async () => ({ tagIds: [] as string[], stageId: null as string | null })),
    sendMedia: vi.fn(async () => ({ messageId: "m" })),
    loadMedia: vi.fn(async () => ({ ok: true as const, bytes: 1, mimeType: "image/png", fileName: "a.png" })),
    isOptedOut: vi.fn(async () => false),
    recentAutomaticSends: vi.fn(async () => [] as Date[]),
    defer: vi.fn(async () => {}),
    applyTag: vi.fn(async () => "added" as const),
    moveContactToStage: vi.fn(async () => ({ status: "contact_has_no_lead" as const })),
    loadTarget: vi.fn(async () => null),
    openConversation: vi.fn(async () => (over.open === undefined ? opened : over.open)),
    templateStatus: vi.fn(async () => (over.templateStatus === undefined ? "approved" : over.templateStatus)),
    sendText: vi.fn(async () => ({ messageId: "msg_t" })),
    sendTemplate: vi.fn(async () => ({ messageId: "msg_tpl" })),
    waMessageIdOf: vi.fn(async () => "wamid.1"),
    hasSuccessLog: vi.fn(async () => false),
    writeLog: vi.fn(async (e: LogInput) => void logs.push(e)),
    completeAndAdvance: vi.fn(async () => null),
    markFailed: vi.fn(async () => undefined),
    markCancelled: vi.fn(async () => undefined),
    reschedule: vi.fn(async () => undefined),
  } satisfies Deps;
  return { deps, logs, run: () => processRow(row, deps) };
}

describe("processRow — cliente sin chat", () => {
  it("con «También a clientes sin chat» y plantilla aprobada: abre el chat y envía la plantilla con su nombre", async () => {
    const t = engine();
    expect(await t.run()).toBe("completed");
    expect(t.deps.openConversation).toHaveBeenCalledWith("org_1", "alejandro");
    expect(t.deps.sendTemplate).toHaveBeenCalledWith({ organizationId: "org_1", conversationId: "cv_new", templateId: "tpl_dia", variables: ["Alejandro"] });
    expect(t.logs[0]).toMatchObject({ status: "success" });
    expect(t.logs[0]!.metadata).toMatchObject({ openedChat: true });
  });
  it("un texto libre no abre el chat: falla «no_conversation_requires_template» y no envía nada", async () => {
    const t = engine({ stepConfig: { content: "Feliz cumple" } });
    expect(await t.run()).toBe("failed");
    expect(t.deps.openConversation).not.toHaveBeenCalled();
    expect(t.deps.sendText).not.toHaveBeenCalled();
    expect(t.deps.markFailed).toHaveBeenCalledWith(expect.anything(), "no_conversation_requires_template");
  });
  it("una plantilla sin aprobar tampoco", async () => {
    const t = engine({ templateStatus: "pending" });
    expect(await t.run()).toBe("failed");
    expect(t.deps.openConversation).not.toHaveBeenCalled();
  });
  it("una ejecución que no lo permite (otro disparador) sigue fallando «no_conversation» sin abrir nada", async () => {
    const t = engine({ context: {} });
    expect(await t.run()).toBe("failed");
    expect(t.deps.openConversation).not.toHaveBeenCalled();
    expect(t.deps.markFailed).toHaveBeenCalledWith(expect.anything(), "no_conversation");
  });
  it("si no se pudo abrir (baja, sin número) falla «no_conversation»", async () => {
    const t = engine({ open: null });
    expect(await t.run()).toBe("failed");
    expect(t.deps.sendTemplate).not.toHaveBeenCalled();
  });
});

/* ─── Eventos: omitidos con motivo, ventana y llaves equivalentes ─── */

function eventStore(opts: { hasChat?: boolean; lastInboundAt?: Date | null; plan: SendPlan }) {
  const enqueued: EnqueueInput[] = [];
  const skips: SkipInput[] = [];
  const store = {
    listOrganizationIds: vi.fn(async () => ["org_1"]),
    activeFlows: vi.fn(async () => [{ id: "aut_combo", organizationId: "org_1", triggerConfig: { campaignId: "120251689665420564" } }]),
    timezone: vi.fn(async () => LIMA),
    birthdayContacts: vi.fn(async () => []),
    hasRealConversation: vi.fn(async () => opts.hasChat ?? true),
    enqueueFirstStep: vi.fn(async (i: EnqueueInput) => {
      enqueued.push(i);
      return true;
    }),
    cancelPendingForBooking: vi.fn(async () => 0),
    logSkip: vi.fn(async (s: SkipInput) => void skips.push(s)),
    sendPlan: vi.fn(async () => opts.plan),
    lastInboundAt: vi.fn(async () => opts.lastInboundAt ?? null),
  } satisfies TriggerStore;
  return { store, enqueued, skips };
}

describe("disparo de anuncio (Combo Fresh)", () => {
  const at = new Date("2026-11-25T23:44:00Z");
  const comboFresh = analyzeSendPlan([delay("d", 5, "seconds"), text("t")], [edge("d", "t")], "d", () => true);
  const hierarchy = { adId: "ad_1", adsetId: "set_1", campaignId: "120251689665420564" };
  const event = (store: TriggerStore, last: Date | null) =>
    emitAutomationEvent(
      {
        organizationId: "org_1",
        trigger: "ad_referral",
        contactId: "ct_yisus",
        dedupeKey: "ad_referral:ad_1",
        dedupeKeyFor: () => "ad_referral:campaign:120251689665420564",
        equivalentKeysFor: () => adReferralEquivalentKeys(hierarchy),
        gate: adWindowGate("org_1", store, async () => last, () => at),
      },
      store,
      () => at
    );

  it("Yisus (25,4 h sin escribir): no arranca y queda omitido «window_closed» con las horas", async () => {
    const last = new Date(at.getTime() - 25.4 * 3_600_000);
    const { store, enqueued, skips } = eventStore({ plan: comboFresh, lastInboundAt: last });
    expect(await event(store, last)).toBe(0);
    expect(enqueued).toHaveLength(0);
    expect(skips[0]).toMatchObject({ reason: "window_closed", skipKey: "ad_referral:campaign:120251689665420564" });
    expect(skips[0]!.detail).toMatchObject({ hoursSinceLastMessage: 25.4, firstSend: "text" });
  });
  it("Geanpier (16,2 h): arranca, y lleva las llaves equivalentes del anuncio, su conjunto y su campaña", async () => {
    const last = new Date(at.getTime() - 16.2 * 3_600_000);
    const { store, enqueued } = eventStore({ plan: comboFresh, lastInboundAt: last });
    expect(await event(store, last)).toBe(1);
    expect(enqueued[0]!.equivalentKeys).toEqual(["ad_referral:ad_1", "ad_referral:adset:set_1", "ad_referral:campaign:120251689665420564"]);
  });
  it("un cliente sin chat queda omitido en cada flujo («no_chat_event»), no desaparece", async () => {
    const { store, enqueued, skips } = eventStore({ plan: comboFresh, hasChat: false });
    expect(await event(store, null)).toBe(0);
    expect(enqueued).toHaveLength(0);
    expect(skips[0]).toMatchObject({ reason: "no_chat_event", flowId: "aut_combo" });
  });
});

/* ─── Rescate: {{descuento}} y variables vacías ─── */

describe("variables de plantilla", () => {
  const ctx = (percent: number | null) => buildBirthdayRunContext({ today: "2026-11-30", birthdayDay: 4, benefit: "20% de descuento", percent });
  it("{{descuento}} en un rescate es el % de cumpleaños de Caja (no un número fijo)", () => {
    expect(renderVars("{{descuento}}", { name: "x", birthday: ctx(15) })).toBe("15");
    expect(renderVars("{{descuento}}", { name: "x", birthday: ctx(30) })).toBe("30");
    expect(renderVars("{{descuento}}", { name: "x", birthday: ctx(null) })).toBe("");
  });
  it("el % de un premio de fidelidad sigue mandando en su flujo", () => {
    expect(renderVars("{{descuento}}", { name: "x", loyalty: { discountPercentage: 10 } as never, birthday: ctx(15) })).toBe("10");
  });
  it("detecta {{2}} vacío (el caso de jaquien mariano) y lo dice en español", () => {
    const gaps = templateVariableGaps(2, ["{{name}}", "{{descuento}}"], (raw) => renderVars(raw, { name: "jaquien", birthday: ctx(null) }));
    expect(gaps).toEqual([{ position: 2, source: "{{descuento}}" }]);
    expect(describeVariableGaps("rescate_cumpleanos", gaps)).toBe("La plantilla «rescate_cumpleanos» necesita {{2}} («{{descuento}}» queda vacío).");
    expect(templateVariableGaps(2, ["{{name}}"], (r) => r)).toEqual([{ position: 2, source: null }]);
    expect(templateVariableGaps(2, ["{{name}}", "{{descuento}}"], (raw) => renderVars(raw, { name: "jaquien", birthday: ctx(20) }))).toEqual([]);
  });
});

describe("launchBirthdayRescue — revisa las variables antes de enviar", () => {
  function deps(percent: number | null, gapsFor: (render: (raw: string) => string) => ReturnType<NonNullable<RescueDeps["templateGaps"]>>) {
    const enqueue = vi.fn(async () => true);
    const d: RescueDeps = {
      loadFlow: async () => ({ id: "aut_rescate", triggerType: "manual", active: true }),
      flowGreets: async () => false,
      templateGaps: async (_o, _f, render) => gapsFor(render),
      audience: async () => ({ today: "2026-11-30", windowDays: 1, benefit: "tu beneficio de cumpleaños", percent, clients: [{ id: "jaquien", day: 4, rescueBlock: null }] }),
      claim: async () => true,
      release: async () => {},
      enqueue,
      now: () => new Date("2026-11-30T15:05:00Z"),
    };
    return { d, enqueue };
  }
  const realGaps = async (render: (raw: string) => string) => {
    const g = templateVariableGaps(2, ["{{name}}", "{{descuento}}"], render);
    return g.length ? [{ stepId: "s", templateId: "tpl_weys", templateName: "rescate_cumpleanos", gaps: g }] : [];
  };
  it("sin descuento de cumpleaños en Caja: 422 «missing_variable» y NO encola a nadie", async () => {
    const { d, enqueue } = deps(null, realGaps);
    const err = await launchBirthdayRescue({ organizationId: "org_1", flowId: "aut_rescate", triggeredBy: null }, d).catch((e) => e);
    expect(err).toMatchObject({ code: "missing_variable", status: 422 });
    expect(String(err.message)).toContain("{{2}}");
    expect(String(err.message)).toContain("Caja");
    expect(enqueue).not.toHaveBeenCalled();
  });
  it("con el % de Caja: encola y el contexto lleva ese % para {{descuento}}", async () => {
    const { d, enqueue } = deps(25, realGaps);
    const r = await launchBirthdayRescue({ organizationId: "org_1", flowId: "aut_rescate", triggeredBy: null }, d);
    expect(r.enqueued).toBe(1);
    const call = (enqueue.mock.calls[0] as unknown as [{ context: { birthday: { percent: number } } }])[0];
    expect(call.context.birthday.percent).toBe(25);
  });
});
