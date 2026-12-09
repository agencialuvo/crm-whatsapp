import { describe, expect, it } from "vitest";
import {
  compileLinearEdges,
  conditionConfigSchema,
  conditionRuleSchema,
  evaluateCondition,
  evaluateSwitch,
  readLoyaltyContext,
  renderVars,
  ruleNeedsBenefits,
  ruleNeedsRunContext,
  type ConditionFacts,
  type ConditionRule,
} from "@/lib/automation";
import { describeRule } from "@/lib/automation-dto";
import { loyaltyMilestoneSchema } from "@/lib/loyalty";
import {
  isRewardExpired,
  parseRewardUnlocks,
  rewardExpiresOn,
  rewardStatusOf,
  withUnlocked,
  withoutUnlocked,
} from "@/lib/loyalty-expiry";
import { todayInTz } from "@/lib/time/slots";

const facts = (over: Partial<ConditionFacts> = {}): ConditionFacts => ({ tagIds: [], stageId: null, booking: null, ...over });
const rule = (r: unknown) => conditionRuleSchema.parse(r) as ConditionRule;
const ev = (r: unknown, f: Partial<ConditionFacts> = {}) => evaluateCondition(rule(r), facts(f)).result;

describe("condiciones compuestas (all_of / any_of)", () => {
  const vip = { type: "tag_has", tagId: "tag_vip" };
  const cerca = { type: "stamps_remaining_lte", stamps: 2 };

  it("una regla simple sigue siendo válida y se evalúa igual (compatibilidad)", () => {
    expect(conditionRuleSchema.safeParse({ type: "tag_has", tagId: "t1" }).success).toBe(true);
    expect(conditionConfigSchema.parse({ rule: { type: "birthday_today" } })).toMatchObject({ ifTrue: "continue", ifFalse: "stop" });
    expect(ev({ type: "visits_gte", visits: 3 }, { visitCount: 3 })).toBe(true);
  });

  it("all_of exige todas; any_of, al menos una", () => {
    const all = { type: "all_of", rules: [vip, cerca] };
    const any = { type: "any_of", rules: [vip, cerca] };
    const both = { tagIds: ["tag_vip"], stampsToNextMilestone: 1 };
    const onlyTag = { tagIds: ["tag_vip"], stampsToNextMilestone: 5 };
    const onlyStamps = { stampsToNextMilestone: 1 };
    expect([ev(all, both), ev(all, onlyTag), ev(all, onlyStamps), ev(all, {})]).toEqual([true, false, false, false]);
    expect([ev(any, both), ev(any, onlyTag), ev(any, onlyStamps), ev(any, {})]).toEqual([true, true, true, false]);
  });

  it("una combinación necesita 2 a 8 reglas simples y no contiene otras combinaciones", () => {
    expect(conditionRuleSchema.safeParse({ type: "all_of", rules: [vip] }).success).toBe(false);
    expect(conditionRuleSchema.safeParse({ type: "any_of", rules: Array(9).fill(vip) }).success).toBe(false);
    expect(conditionRuleSchema.safeParse({ type: "any_of", rules: Array(8).fill(vip) }).success).toBe(true);
    expect(conditionRuleSchema.safeParse({ type: "all_of", rules: [vip, { type: "any_of", rules: [vip, cerca] }] }).success).toBe(false);
  });

  it("las reglas de dentro se validan igual que sueltas (rango de sellos invertido, tag sin id)", () => {
    expect(conditionRuleSchema.safeParse({ type: "all_of", rules: [vip, { type: "stamps_between", min: 5, max: 2 }] }).success).toBe(false);
    expect(conditionRuleSchema.safeParse({ type: "any_of", rules: [vip, { type: "tag_has" }] }).success).toBe(false);
  });

  it("funciona dentro de un switch y no cambia las aristas del Modo Simple", () => {
    const cases = [
      { id: "a", label: "VIP cerca", rule: rule({ type: "all_of", rules: [vip, cerca] }) },
      { id: "b", label: "Cualquiera", rule: rule({ type: "any_of", rules: [vip, cerca] }) },
    ];
    expect(evaluateSwitch(cases, facts({ tagIds: ["tag_vip"], stampsToNextMilestone: 1 })).handle).toBe("case_a");
    expect(evaluateSwitch(cases, facts({ tagIds: ["tag_vip"] })).handle).toBe("case_b");
    expect(evaluateSwitch(cases, facts()).handle).toBe("default");
    const edges = compileLinearEdges([
      { id: "c", stepType: "condition", config: { rule: { type: "any_of", rules: [vip, cerca] } } },
      { id: "m", stepType: "send_whatsapp", config: {} },
    ]);
    expect(edges).toEqual([{ sourceStepId: "c", targetStepId: "m", sourceHandle: "true" }]);
  });

  it("el motor sabe qué consultas necesita una combinación", () => {
    const r = rule({ type: "any_of", rules: [vip, { type: "benefit_used", benefit: "birthday", period: "year" }] });
    expect(ruleNeedsBenefits(r)).toBe(true);
    expect(ruleNeedsBenefits(rule(vip))).toBe(false);
    expect(ruleNeedsRunContext(rule({ type: "all_of", rules: [vip, { type: "var_compare", key: "x", op: "gt", value: "1" }] }))).toBe(true);
    expect(ruleNeedsRunContext(rule(vip))).toBe(false);
  });

  it("describeRule explica la combinación en una frase", () => {
    expect(describeRule(rule({ type: "all_of", rules: [{ type: "birthday_today" }, cerca] }))).toBe(
      "Se cumplen todas: Hoy es su cumpleaños y Le faltan como máximo 2 sellos para su próximo premio"
    );
    expect(describeRule(rule({ type: "any_of", rules: [{ type: "birthday_today" }, { type: "has_upcoming_booking" }] }))).toContain(" o ");
  });
});

describe("benefit_used (ya aprovechó el beneficio)", () => {
  const used = { loyalty_reward: { month: true, year: true }, birthday: { month: false, year: true } };
  it("distingue beneficio y periodo", () => {
    const r = (benefit: string, period: string) => ev({ type: "benefit_used", benefit, period }, { benefitUsed: used });
    expect(r("loyalty_reward", "month")).toBe(true);
    expect(r("birthday", "month")).toBe(false);
    expect(r("birthday", "year")).toBe(true);
  });
  it("sin dato no se cumple (el motor no lo calculó)", () => {
    expect(ev({ type: "benefit_used", benefit: "birthday", period: "year" })).toBe(false);
  });
});

describe("var_compare y metric_compare", () => {
  const cmp = (op: string, value: string, vars: Record<string, string | number | boolean>, extra: Partial<ConditionFacts> = {}) =>
    ev({ type: "var_compare", key: "x", op, value }, { vars, ...extra });

  it("números contra números (no como texto: 10 > 9)", () => {
    expect(cmp("gt", "9", { x: 10 })).toBe(true);
    expect(cmp("gt", "9", { x: "10" })).toBe(true);
    expect(cmp("lte", "5", { x: 5 })).toBe(true);
    expect(cmp("lt", "5", { x: 5 })).toBe(false);
    expect(cmp("eq", "5", { x: "5.0" })).toBe(true);
  });

  it("fechas AAAA-MM-DD contra fechas, con hoy / hoy+N / hoy-N del negocio", () => {
    const today = { today: "2026-12-09" };
    expect(cmp("lt", "2026-12-31", { x: "2026-12-10" })).toBe(true);
    expect(cmp("gte", "hoy", { x: "2026-12-09" }, today)).toBe(true); // vence hoy: todavía vale
    expect(cmp("gte", "hoy", { x: "2026-12-08" }, today)).toBe(false); // ya venció
    expect(cmp("lte", "hoy+7", { x: "2026-12-16" }, today)).toBe(true);
    expect(cmp("lte", "hoy+7", { x: "2026-12-17" }, today)).toBe(false);
    expect(cmp("gt", "hoy-3", { x: "2026-12-07" }, today)).toBe(true);
    expect(cmp("gte", "hoy+30", { x: "2027-01-08" }, today)).toBe(true); // cruza el año
    expect(cmp("lt", "2026-12-09", { x: "2026-02-31" })).toBe(false); // fecha inexistente: no es fecha
  });

  it("sin «hoy» una comparación relativa no se cumple; con otra zona el mismo instante da otro día", () => {
    expect(cmp("gte", "hoy", { x: "2026-12-09" })).toBe(false);
    const instant = new Date("2026-12-10T03:00:00Z");
    const lima = todayInTz(instant, "America/Lima"); // 9 de dic, 22:00
    const madrid = todayInTz(instant, "Europe/Madrid"); // 10 de dic, 04:00
    expect([lima, madrid]).toEqual(["2026-12-09", "2026-12-10"]);
    expect(cmp("gte", "hoy", { x: "2026-12-09" }, { today: lima })).toBe(true);
    expect(cmp("gte", "hoy", { x: "2026-12-09" }, { today: madrid })).toBe(false);
  });

  it("texto: solo igualdad; ordenar texto no se cumple; sin definir solo cumple «distinta»", () => {
    expect(cmp("eq", "oro", { x: "oro" })).toBe(true);
    expect(cmp("neq", "oro", { x: "plata" })).toBe(true);
    expect(cmp("gt", "a", { x: "b" })).toBe(false);
    expect(cmp("eq", "1", {})).toBe(false);
    expect(cmp("neq", "1", {})).toBe(true);
    expect(conditionRuleSchema.safeParse({ type: "var_compare", key: "Mal Nombre", op: "eq", value: "1" }).success).toBe(false);
  });

  it("metric_compare: sellos, visitas y días; sin dato (nunca vino) no se cumple", () => {
    const m = (metric: string, op: string, value: number, f: Partial<ConditionFacts>) => ev({ type: "metric_compare", metric, op, value }, f);
    expect(m("stamps", "gte", 3, { stamps: 3 })).toBe(true);
    expect(m("visits", "lt", 2, { visitCount: 1 })).toBe(true);
    expect(m("days_since_last_visit", "gte", 30, { daysSinceLastVisit: 45 })).toBe(true);
    expect(m("days_since_last_visit", "gte", 30, { daysSinceLastVisit: null })).toBe(false);
    expect(m("days_since_last_visit", "lt", 30, {})).toBe(false);
    expect(m("days_to_next_booking", "eq", 0, { daysToNextBooking: 0 })).toBe(true);
    expect(m("stamps_remaining", "lte", 1, { stampsToNextMilestone: null })).toBe(false);
  });
});

describe("vigencia de premios (reward_status y variables)", () => {
  it("reward_status mira el estado de la tarjeta; sin dato = none", () => {
    expect(ev({ type: "reward_status", status: "valid" }, { rewardStatus: "valid" })).toBe(true);
    expect(ev({ type: "reward_status", status: "expired" }, { rewardStatus: "valid" })).toBe(false);
    expect(ev({ type: "reward_status", status: "none" })).toBe(true);
  });

  it("{{vence}}, {{vence_iso}} y {{dias_para_vencer}} salen del premio y del «hoy» del negocio", () => {
    const loyalty = readLoyaltyContext({ loyalty: { milestoneStamps: 4, title: "Premio", expiresOn: "2026-12-24" } });
    const dates = { today: "2026-12-09" };
    expect(renderVars("vence el {{vence}}", { name: null, loyalty, dates })).toBe("vence el 24 de diciembre");
    expect(renderVars("{{vigencia_hasta}}", { name: null, loyalty, dates })).toBe("24 de diciembre");
    expect(renderVars("{{vence_iso}}", { name: null, loyalty, dates })).toBe("2026-12-24");
    expect(renderVars("{{dias_para_vencer}}", { name: null, loyalty, dates })).toBe("15");
    expect(renderVars("{{dias_para_vencer}}", { name: null, loyalty, dates: { today: "2026-12-24" } })).toBe("0");
    expect(renderVars("{{dias_para_vencer}}", { name: null, loyalty, dates: { today: "2026-12-30" } })).toBe("-6");
  });

  it("un premio que no vence deja las variables vacías (nunca «undefined»)", () => {
    const loyalty = readLoyaltyContext({ loyalty: { milestoneStamps: 4, title: "Premio" } });
    expect(renderVars("a{{vence}}b{{vence_iso}}c{{dias_para_vencer}}d", { name: null, loyalty, dates: { today: "2026-12-09" } })).toBe("abcd");
    expect(readLoyaltyContext({ loyalty: { milestoneStamps: 4, expiresOn: "no-es-fecha" } })?.expiresOn).toBeNull();
  });
});

describe("loyalty-expiry (puro)", () => {
  it("rewardExpiresOn suma días de calendario del negocio, cruzando mes, año y 29 de febrero", () => {
    expect(rewardExpiresOn("2026-12-09", 30)).toBe("2027-01-08");
    expect(rewardExpiresOn("2028-02-20", 10)).toBe("2028-03-01");
    expect(rewardExpiresOn("2026-02-20", 10)).toBe("2026-03-02");
    expect(rewardExpiresOn("2026-12-09", undefined)).toBeNull();
    expect(rewardExpiresOn("2026-12-09", 0)).toBeNull();
    expect(rewardExpiresOn("2026-12-09", 99999)).toBeNull();
  });

  it("el día de desbloqueo depende de la zona: el mismo instante vence un día distinto", () => {
    const instant = new Date("2026-12-10T03:00:00Z");
    expect(rewardExpiresOn(todayInTz(instant, "America/Lima"), 7)).toBe("2026-12-16");
    expect(rewardExpiresOn(todayInTz(instant, "Europe/Madrid"), 7)).toBe("2026-12-17");
  });

  it("vale TODO el día de vencimiento y vence al siguiente", () => {
    const e = { expiresOn: "2026-12-24" };
    expect(isRewardExpired(e, "2026-12-23")).toBe(false);
    expect(isRewardExpired(e, "2026-12-24")).toBe(false);
    expect(isRewardExpired(e, "2026-12-25")).toBe(true);
    expect(isRewardExpired({ expiresOn: null }, "2099-01-01")).toBe(false);
    expect(isRewardExpired(undefined, "2099-01-01")).toBe(false); // sin registro (premio de antes): no vence
  });

  it("rewardStatusOf: none / valid / expired y el vencimiento más próximo", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    const unlocks = withUnlocked({}, [{ stamps: 4, expiresInDays: 5 }, { stamps: 8, expiresInDays: 30 }], now, "2026-12-09");
    expect(rewardStatusOf({ reachedStamps: [], unlocks, today: "2026-12-09" })).toEqual({ status: "none", expiresOn: null });
    expect(rewardStatusOf({ reachedStamps: [4, 8], unlocks, today: "2026-12-09" })).toEqual({ status: "valid", expiresOn: "2026-12-14" });
    // El de 4 venció; el de 8 sigue.
    expect(rewardStatusOf({ reachedStamps: [4, 8], unlocks, today: "2026-12-15" })).toEqual({ status: "valid", expiresOn: "2027-01-08" });
    expect(rewardStatusOf({ reachedStamps: [4], unlocks, today: "2026-12-15" })).toEqual({ status: "expired", expiresOn: null });
    // Premio alcanzado sin registro (ganado antes de la vigencia): vigente, sin vencimiento.
    expect(rewardStatusOf({ reachedStamps: [3], unlocks: {}, today: "2030-01-01" })).toEqual({ status: "valid", expiresOn: null });
  });

  it("canjear quita el registro; volver a ganarlo reinicia la vigencia; un JSON raro no rompe", () => {
    const a = withUnlocked({}, [{ stamps: 4, expiresInDays: 5 }], new Date("2026-12-09T12:00:00Z"), "2026-12-09");
    expect(withoutUnlocked(a, 4)).toEqual({});
    expect(withUnlocked(a, [{ stamps: 4, expiresInDays: 5 }], new Date("2027-01-01T12:00:00Z"), "2027-01-01")["4"]!.expiresOn).toBe("2027-01-06");
    expect(parseRewardUnlocks("basura")).toEqual({});
    expect(parseRewardUnlocks({ "4": { unlockedAt: "x", expiresOn: "mal" }, hola: {}, "8": null })).toEqual({ "4": { unlockedAt: "x", expiresOn: null } });
  });

  it("el hito acepta expiresInDays opcional (1 a 3650) y no lo exige", () => {
    const base = { stamps: 4, rewardType: "service_free" };
    expect(loyaltyMilestoneSchema.parse(base)).not.toHaveProperty("expiresInDays");
    expect(loyaltyMilestoneSchema.parse({ ...base, expiresInDays: null })).not.toHaveProperty("expiresInDays");
    expect(loyaltyMilestoneSchema.parse({ ...base, expiresInDays: 30 })).toMatchObject({ expiresInDays: 30 });
    expect(loyaltyMilestoneSchema.safeParse({ ...base, expiresInDays: 0 }).success).toBe(false);
    expect(loyaltyMilestoneSchema.safeParse({ ...base, expiresInDays: 3651 }).success).toBe(false);
    expect(loyaltyMilestoneSchema.safeParse({ ...base, expiresInDays: 1.5 }).success).toBe(false);
  });
});
