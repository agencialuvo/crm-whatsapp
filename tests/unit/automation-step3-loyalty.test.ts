import type { BirthdayCandidate } from "@/lib/automation-reach";
import { describe, expect, it, vi } from "vitest";
import { loyaltyExpiringDedupeKey, loyaltyRedeemDedupeKey, readLoyaltyContext, renderVars } from "@/lib/automation";
import { FLOW_TRIGGER_TYPES, TRIGGER_CONFIG_SCHEMAS, flowCreateSchema, parseTriggerConfigFor } from "@/lib/automation-schemas";
import { TRIGGER_HINTS, TRIGGER_LABELS, describeTrigger, isLoyaltyRewardTrigger, triggerLabel } from "@/lib/automation-dto";
import { PALETTE } from "@/lib/automation-canvas";
import { EXPIRY_REMINDER_DEFAULT_DAYS, EXPIRY_REMINDER_MAX_DAYS, expiringRewards, type RewardUnlocks } from "@/lib/loyalty-expiry";
import { activeFlowLimitOf, canActivateFlow, flowLimitMessage } from "@/lib/plan-limits";
import { onLoyaltyRewardRedeemed, type LoyaltyRedeemInput } from "@/server/automation/triggers";
import { runExpiryReminders, type ExpiryCard, type ExpiryDeps } from "@/server/automation/expiry-reminders";
import type { EnqueueInput, FlowRef, TriggerStore } from "@/server/automation/trigger-store";
import type { LoyaltyMilestone } from "@/lib/db/schema";

/**
 * Paso 3 (sin base de datos): los disparadores «Premio canjeado» y «Premio por vencer», la ventana de aviso (en la zona del
 * negocio), y el límite de automatizaciones encendidas por plan. Lo que toca Postgres vive en `automation-step3-live.test.ts`.
 */

function fakeStore(flowsByType: Record<string, FlowRef[]>, opts: { tz?: string; chats?: string[] } = {}) {
  const keys = new Set<string>();
  const enqueued: EnqueueInput[] = [];
  const store = {
    listOrganizationIds: vi.fn(async () => ["org_1"]),
    activeFlows: vi.fn(async (_org: string, type: string) => flowsByType[type] ?? []),
    timezone: vi.fn(async () => opts.tz ?? "UTC"),
    birthdayContacts: vi.fn(async () => [] as BirthdayCandidate[]),
    hasRealConversation: vi.fn(async (_o: string, c: string) => (opts.chats ?? ["ct_1", "ct_2"]).includes(c)),
    enqueueFirstStep: vi.fn(async (i: EnqueueInput) => {
      const k = [i.organizationId, i.flowId, i.contactId, i.dedupeKey].join("|");
      if (keys.has(k)) return false;
      keys.add(k);
      enqueued.push(i);
      return true;
    }),
    cancelPendingForBooking: vi.fn(async () => 0),
  } satisfies TriggerStore;
  return { store, enqueued };
}
const flow = (id: string, triggerConfig: unknown = null, createdAt?: Date): FlowRef => ({ id, organizationId: "org_1", triggerConfig, ...(createdAt ? { createdAt } : {}) });
const NOW = new Date("2026-03-15T15:00:00.000Z");
const on = () => true;

describe("catálogo de disparadores", () => {
  it("los dos nuevos están en la API, con etiqueta, ayuda y bloque en la paleta", () => {
    for (const t of ["loyalty_reward_redeemed", "loyalty_reward_expiring"] as const) {
      expect(FLOW_TRIGGER_TYPES).toContain(t);
      expect(TRIGGER_LABELS[t]).toBeTruthy();
      expect(TRIGGER_HINTS[t]).toBeTruthy();
      expect(triggerLabel(t)).not.toBe(t);
      expect(PALETTE.some((p) => p.id === `trigger:${t}`)).toBe(true);
      expect(isLoyaltyRewardTrigger(t)).toBe(true);
    }
    // Los de siempre siguen donde estaban.
    for (const t of ["birthday", "sale_completed", "loyalty_reward_unlocked", "loyalty_stamp_earned", "manual"]) expect(FLOW_TRIGGER_TYPES).toContain(t);
    expect(isLoyaltyRewardTrigger("loyalty_stamp_earned")).toBe(false);
    // Un esquema de ajustes por cada tipo (el `satisfies` lo exige al compilar; aquí, que ninguno falte).
    for (const t of FLOW_TRIGGER_TYPES) expect(TRIGGER_CONFIG_SCHEMAS[t], t).toBeTruthy();
  });

  it("ajustes: `stamps` para el canje; `daysBefore` (1–90) y `stamps` para el vencimiento; claves ajenas se rechazan", () => {
    expect(parseTriggerConfigFor("loyalty_reward_redeemed", { stamps: 8 })).toEqual({ ok: true, value: { stamps: 8 } });
    expect(parseTriggerConfigFor("loyalty_reward_redeemed", {})).toEqual({ ok: true, value: null });
    expect(parseTriggerConfigFor("loyalty_reward_redeemed", { daysBefore: 3 }).ok).toBe(false);
    expect(parseTriggerConfigFor("loyalty_reward_expiring", { daysBefore: 5, stamps: 8 })).toEqual({ ok: true, value: { daysBefore: 5, stamps: 8 } });
    expect(parseTriggerConfigFor("loyalty_reward_expiring", { daysBefore: 0 }).ok).toBe(false);
    expect(parseTriggerConfigFor("loyalty_reward_expiring", { daysBefore: EXPIRY_REMINDER_MAX_DAYS + 1 }).ok).toBe(false);
    expect(parseTriggerConfigFor("loyalty_reward_expiring", { days: 3 }).ok).toBe(false);
    expect(flowCreateSchema.safeParse({ name: "Canje", triggerType: "loyalty_reward_redeemed", triggerConfig: null }).success).toBe(true);
    expect(flowCreateSchema.safeParse({ name: "Aviso", triggerType: "loyalty_reward_expiring", triggerConfig: { daysBefore: 7 } }).success).toBe(true);
  });

  it("describeTrigger los cuenta en una frase neutra", () => {
    expect(describeTrigger("loyalty_reward_redeemed", null)).toBe("Cuando un cliente canjea un premio de fidelidad");
    expect(describeTrigger("loyalty_reward_redeemed", { stamps: 8 })).toBe("Cuando un cliente canjea el premio de 8 sellos");
    expect(describeTrigger("loyalty_reward_expiring", null)).toBe(`${EXPIRY_REMINDER_DEFAULT_DAYS} días antes de que venza un premio de fidelidad`);
    expect(describeTrigger("loyalty_reward_expiring", { daysBefore: 1, stamps: 4 })).toBe("1 día antes de que venza el premio de 4 sellos");
  });
});

describe("loyalty_reward_redeemed", () => {
  const input = (over: Partial<LoyaltyRedeemInput> = {}): LoyaltyRedeemInput => ({
    organizationId: "org_1",
    contactId: "ct_1",
    transactionId: "ltr_9",
    currentStamps: 1,
    redeemed: { stamps: 8, title: "50% de descuento", rewardType: "percentage_discount", discountPercentage: 50 },
    ...over,
  });

  it("arranca cada flujo activo una vez por canje, con el hito en el contexto y la llave del movimiento", async () => {
    const { store, enqueued } = fakeStore({ loyalty_reward_redeemed: [flow("a"), flow("b")] });
    expect(await onLoyaltyRewardRedeemed(input(), store, on, () => NOW)).toBe(2);
    expect(enqueued.map((e) => [e.flowId, e.dedupeKey])).toEqual([
      ["a", loyaltyRedeemDedupeKey("ltr_9")],
      ["b", loyaltyRedeemDedupeKey("ltr_9")],
    ]);
    const ctx = enqueued[0]!.context as { loyalty: Record<string, unknown> };
    expect(ctx.loyalty).toMatchObject({ milestoneStamps: 8, title: "50% de descuento", discountPercentage: 50, currentStamps: 1, transactionId: "ltr_9" });
    // Un canje ya entregó el premio: no hay vencimiento.
    expect(ctx.loyalty.expiresOn).toBeUndefined();
    expect(renderVars("{{premio}} {{descuento}}% [{{vence}}]", { name: "Ana", loyalty: readLoyaltyContext(enqueued[0]!.context) })).toBe("50% de descuento 50% []");
  });

  it("es idempotente: el mismo canje dos veces no duplica", async () => {
    const { store, enqueued } = fakeStore({ loyalty_reward_redeemed: [flow("a")] });
    expect(await onLoyaltyRewardRedeemed(input(), store, on, () => NOW)).toBe(1);
    expect(await onLoyaltyRewardRedeemed(input(), store, on, () => NOW)).toBe(0);
    expect(enqueued).toHaveLength(1);
    // Otro canje (otro movimiento) sí arranca otro.
    expect(await onLoyaltyRewardRedeemed(input({ transactionId: "ltr_10" }), store, on, () => NOW)).toBe(1);
  });

  it("el filtro por premio acota: solo el hito de esos sellos (o cualquiera si no hay filtro)", async () => {
    const { store, enqueued } = fakeStore({ loyalty_reward_redeemed: [flow("exacto", { stamps: 8 }), flow("otro", { stamps: 4 }), flow("todos")] });
    await onLoyaltyRewardRedeemed(input(), store, on, () => NOW);
    expect(enqueued.map((e) => e.flowId)).toEqual(["exacto", "todos"]);
  });

  it("apagado no hace nada; sin chat real no encola; un fallo del almacén no lanza", async () => {
    const off = fakeStore({ loyalty_reward_redeemed: [flow("a")] });
    expect(await onLoyaltyRewardRedeemed(input(), off.store, () => false, () => NOW)).toBe(0);
    expect(off.store.activeFlows).not.toHaveBeenCalled();
    const nochat = fakeStore({ loyalty_reward_redeemed: [flow("a")] }, { chats: [] });
    expect(await onLoyaltyRewardRedeemed(input(), nochat.store, on, () => NOW)).toBe(0);
    const roto = fakeStore({});
    roto.store.activeFlows.mockRejectedValueOnce(new Error("db"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(onLoyaltyRewardRedeemed(input(), roto.store, on, () => NOW)).resolves.toBe(0);
    spy.mockRestore();
  });

  it("la reconciliación no despierta a un flujo creado DESPUÉS del canje", async () => {
    const canje = new Date("2026-03-15T12:00:00.000Z");
    const viejo = flow("viejo", null, new Date("2026-03-01T00:00:00.000Z"));
    const nuevo = flow("nuevo", null, new Date("2026-03-15T13:00:00.000Z"));
    const { store, enqueued } = fakeStore({ loyalty_reward_redeemed: [viejo, nuevo] });
    await onLoyaltyRewardRedeemed(input({ onlyFlowsCreatedAtOrBefore: canje }), store, on, () => NOW);
    expect(enqueued.map((e) => e.flowId)).toEqual(["viejo"]);
  });
});

describe("expiringRewards (ventana de aviso)", () => {
  const unlocks = (entries: Record<string, [string, string | null]>): RewardUnlocks =>
    Object.fromEntries(Object.entries(entries).map(([k, [unlockedAt, expiresOn]]) => [k, { unlockedAt, expiresOn }]));
  const utcDay = (iso: string) => iso.slice(0, 10);

  it("avisa dentro de la ventana, hoy incluido, y no antes ni después", () => {
    const u = unlocks({
      "4": ["2026-03-01T10:00:00.000Z", "2026-03-18"], // 3 días: entra
      "8": ["2026-03-01T10:00:00.000Z", "2026-03-15"], // vence hoy: entra (vale todo el día)
      "12": ["2026-03-01T10:00:00.000Z", "2026-03-19"], // 4 días: aún no
      "16": ["2026-03-01T10:00:00.000Z", "2026-03-14"], // ya venció: no
      "20": ["2026-03-01T10:00:00.000Z", null], // no vence: nada que avisar
    });
    expect(expiringRewards(u, "2026-03-15", 3, utcDay)).toEqual([
      { stamps: 4, expiresOn: "2026-03-18", daysLeft: 3 },
      { stamps: 8, expiresOn: "2026-03-15", daysLeft: 0 },
    ]);
  });

  it("no avisa el mismo día en que se ganó el premio (día del negocio)", () => {
    const u = unlocks({ "4": ["2026-03-15T09:00:00.000Z", "2026-03-17"] });
    expect(expiringRewards(u, "2026-03-15", 3, utcDay)).toEqual([]);
    // Al día siguiente ya entra.
    expect(expiringRewards(u, "2026-03-16", 3, utcDay)).toHaveLength(1);
  });

  it("cruza fin de mes y de año", () => {
    const u = unlocks({ "4": ["2026-12-01T10:00:00.000Z", "2027-01-02"] });
    expect(expiringRewards(u, "2026-12-31", 3, utcDay)).toEqual([{ stamps: 4, expiresOn: "2027-01-02", daysLeft: 2 }]);
  });
});

describe("runExpiryReminders (barrido)", () => {
  const milestones: LoyaltyMilestone[] = [
    { stamps: 4, title: "Servicio de regalo", rewardType: "service_free" } as LoyaltyMilestone,
    { stamps: 8, title: "50% de descuento", rewardType: "percentage_discount", discountPercentage: 50 } as LoyaltyMilestone,
  ];
  const deps = (cards: ExpiryCard[], over: Partial<{ enabled: boolean; milestones: LoyaltyMilestone[] }> = {}): ExpiryDeps => ({
    cardsWithUnlocks: vi.fn(async () => cards),
    program: vi.fn(async () => ({ enabled: over.enabled ?? true, milestones: over.milestones ?? milestones })),
  });
  const card = (contactId: string, entries: Record<string, [string, string | null]>): ExpiryCard => ({
    contactId,
    rewardUnlocks: Object.fromEntries(Object.entries(entries).map(([k, [unlockedAt, expiresOn]]) => [k, { unlockedAt, expiresOn }])),
  });

  it("encola UNA ejecución por premio y vencimiento, aunque el barrido corra muchas veces, con el vencimiento en el contexto", async () => {
    const { store, enqueued } = fakeStore({ loyalty_reward_expiring: [flow("aviso", { daysBefore: 3 })] });
    const d = deps([card("ct_1", { "8": ["2026-03-01T10:00:00.000Z", "2026-03-17"] })]);
    const a = await runExpiryReminders(NOW, store, d, on);
    const b = await runExpiryReminders(new Date(NOW.getTime() + 30 * 60_000), store, d, on);
    expect(a).toMatchObject({ due: 1, enqueued: 1 });
    expect(b.enqueued).toBe(0);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.dedupeKey).toBe(loyaltyExpiringDedupeKey(8, "2026-03-17"));
    const l = readLoyaltyContext(enqueued[0]!.context)!;
    expect(l).toMatchObject({ milestoneStamps: 8, title: "50% de descuento", discountPercentage: 50, expiresOn: "2026-03-17" });
    expect(renderVars("{{premio}} vence {{vence_iso}} ({{dias_para_vencer}})", { name: "Ana", loyalty: l, dates: { today: "2026-03-15" } })).toBe("50% de descuento vence 2026-03-17 (2)");
  });

  it("si el premio se vuelve a ganar (otro vencimiento) avisa de nuevo", async () => {
    const { store, enqueued } = fakeStore({ loyalty_reward_expiring: [flow("aviso")] });
    await runExpiryReminders(NOW, store, deps([card("ct_1", { "8": ["2026-03-01T10:00:00.000Z", "2026-03-17"] })]), on);
    await runExpiryReminders(NOW, store, deps([card("ct_1", { "8": ["2026-03-10T10:00:00.000Z", "2026-03-16"] })]), on);
    expect(enqueued.map((e) => e.dedupeKey)).toEqual([loyaltyExpiringDedupeKey(8, "2026-03-17"), loyaltyExpiringDedupeKey(8, "2026-03-16")]);
  });

  it("cada flujo usa su propia ventana y su filtro de premio", async () => {
    const { store, enqueued } = fakeStore({
      loyalty_reward_expiring: [flow("corto", { daysBefore: 1 }), flow("largo", { daysBefore: 7 }), flow("solo4", { stamps: 4, daysBefore: 7 })],
    });
    const d = deps([card("ct_1", { "8": ["2026-03-01T10:00:00.000Z", "2026-03-19"], "4": ["2026-03-01T10:00:00.000Z", "2026-03-19"] })]);
    await runExpiryReminders(NOW, store, d, on);
    expect(enqueued.map((e) => `${e.flowId}:${(e.context as { loyalty: { milestoneStamps: number } }).loyalty.milestoneStamps}`).sort()).toEqual(["largo:4", "largo:8", "solo4:4"]);
  });

  it("nada que hacer: sin flujos, programa apagado, hito borrado del programa, sin chat o motor apagado", async () => {
    const cards = [card("ct_1", { "8": ["2026-03-01T10:00:00.000Z", "2026-03-17"] })];
    const sinFlujos = fakeStore({});
    const d1 = deps(cards);
    expect((await runExpiryReminders(NOW, sinFlujos.store, d1, on)).enqueued).toBe(0);
    expect(d1.cardsWithUnlocks).not.toHaveBeenCalled();

    const apagado = fakeStore({ loyalty_reward_expiring: [flow("a")] });
    expect((await runExpiryReminders(NOW, apagado.store, deps(cards, { enabled: false }), on)).enqueued).toBe(0);

    const sinHito = fakeStore({ loyalty_reward_expiring: [flow("a")] });
    expect((await runExpiryReminders(NOW, sinHito.store, deps(cards, { milestones: [milestones[0]!] }), on)).enqueued).toBe(0);

    const sinChat = fakeStore({ loyalty_reward_expiring: [flow("a")] }, { chats: [] });
    expect((await runExpiryReminders(NOW, sinChat.store, deps(cards), on)).enqueued).toBe(0);

    const off = fakeStore({ loyalty_reward_expiring: [flow("a")] });
    expect((await runExpiryReminders(NOW, off.store, deps(cards), () => false)).enqueued).toBe(0);
    expect(off.store.listOrganizationIds).not.toHaveBeenCalled();
  });

  it("el «hoy» es el del negocio: cerca de la medianoche cambia según la zona (Lima vs Auckland)", async () => {
    // 2026-03-15T03:00Z = 14-mar 22:00 en Lima (UTC-5) y 15-mar 16:00 en Auckland (UTC+13 en marzo).
    const now = new Date("2026-03-15T03:00:00.000Z");
    const cards = [card("ct_1", { "8": ["2026-03-01T10:00:00.000Z", "2026-03-17"] })];
    // Con 3 días de ventana: Lima (hoy 14) → vence en 3 días: entra. Con 2 días de ventana no entra en Lima, sí en Auckland (hoy 15).
    const lima = fakeStore({ loyalty_reward_expiring: [flow("a", { daysBefore: 2 })] }, { tz: "America/Lima" });
    const auckland = fakeStore({ loyalty_reward_expiring: [flow("a", { daysBefore: 2 })] }, { tz: "Pacific/Auckland" });
    expect((await runExpiryReminders(now, lima.store, deps(cards), on)).enqueued).toBe(0);
    expect((await runExpiryReminders(now, auckland.store, deps(cards), on)).enqueued).toBe(1);
  });
});

describe("límite de automatizaciones encendidas por plan", () => {
  it("ausente, -1 o inválido = sin límite; 0 y N se respetan", () => {
    expect(activeFlowLimitOf(undefined)).toBeNull();
    expect(activeFlowLimitOf({})).toBeNull();
    expect(activeFlowLimitOf({ maxActiveFlows: -1 })).toBeNull();
    expect(activeFlowLimitOf({ maxActiveFlows: 2.5 })).toBeNull();
    expect(activeFlowLimitOf({ maxActiveFlows: "3" })).toBeNull();
    expect(activeFlowLimitOf({ maxActiveFlows: 0 })).toBe(0);
    expect(activeFlowLimitOf({ maxActiveFlows: 5 })).toBe(5);
  });

  it("cabe uno más solo si hay lugar", () => {
    expect(canActivateFlow(null, 999)).toBe(true);
    expect(canActivateFlow(3, 2)).toBe(true);
    expect(canActivateFlow(3, 3)).toBe(false);
    expect(canActivateFlow(0, 0)).toBe(false);
  });

  it("el mensaje es neutro y dice qué hacer", () => {
    expect(flowLimitMessage(1)).toBe("Tu plan permite 1 automatización encendida a la vez. Apaga otra o cambia de plan para encender esta.");
    expect(flowLimitMessage(3)).toContain("3 automatizaciones encendidas");
    expect(flowLimitMessage(0)).toContain("no incluye");
  });
});
