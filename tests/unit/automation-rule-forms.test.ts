import { describe, expect, it } from "vitest";
import { conditionRuleSchema, COMPOUND_MAX_RULES, CONDITION_RULE_TYPES } from "@/lib/automation";
import { stepCreateSchema } from "@/lib/automation-schemas";
import { graphPayloadSchema, validateGraph } from "@/lib/automation-graph";
import {
  CONDITION_RULE_GROUPS,
  CONDITION_RULE_LABELS,
  conditionRuleOptions,
  describeRule,
  describeStep,
  isAdvancedRuleType,
} from "@/lib/automation-dto";
import {
  casesFromConfig,
  casesToConfig,
  caseErrors,
  emptyRuleForm,
  relativeRuleKey,
  ruleFormErrors,
  ruleFormFromRule,
  ruleFromForm,
  withPrefix,
  withRuleType,
} from "@/components/automatizaciones/step-extras";

/**
 * La interfaz de las reglas avanzadas (Condición y Switch): el formulario compartido arma la MISMA regla que acepta el
 * esquema, ida y vuelta, con sus errores y su resumen. Sin navegador: lo que se ve en pantalla vive en `RuleBody`.
 */

const leafs: Record<string, unknown>[] = [
  { type: "benefit_used", benefit: "birthday", period: "year" },
  { type: "benefit_used", benefit: "loyalty_reward", period: "month" },
  { type: "var_compare", key: "vence", op: "lte", value: "hoy+7" },
  { type: "var_compare", key: "puntos", op: "gt", value: "10" },
  { type: "metric_compare", metric: "days_since_last_visit", op: "gte", value: 45 },
  { type: "metric_compare", metric: "stamps_remaining", op: "eq", value: 0 },
  { type: "reward_status", status: "expired" },
  { type: "reward_status", status: "none" },
];

describe("el formulario de regla ⇄ la configuración", () => {
  it.each(leafs)("%j: ida y vuelta exacta y válida para el esquema", (rule) => {
    const form = ruleFormFromRule(rule);
    expect(form.type).toBe(rule.type);
    expect(ruleFromForm(form)).toEqual(rule);
    expect(conditionRuleSchema.safeParse(ruleFromForm(form)).success).toBe(true);
  });

  it.each(["all_of", "any_of"])("%s: guarda sus reglas simples y vuelve igual", (type) => {
    const rule = { type, rules: [{ type: "tag_has", tagId: "tag_1" }, ...leafs.slice(0, 3), { type: "stamps_between", min: 2, max: 6 }] };
    const form = ruleFormFromRule(rule);
    expect(form.subs).toHaveLength(5);
    expect(ruleFromForm(form)).toEqual(rule);
    expect(conditionRuleSchema.safeParse(ruleFromForm(form)).success).toBe(true);
  });

  it("las reglas simples de siempre no cambian", () => {
    const viejas = [
      { type: "tag_has", tagId: "t1" },
      { type: "stage_is", stageId: "s1" },
      { type: "booking_confirmed" },
      { type: "has_upcoming_booking" },
      { type: "visited_within_days", days: 30 },
      { type: "stamps_gte", stamps: 5 },
      { type: "birthday_today" },
      { type: "var_equals", key: "plan", value: "pro" },
      { type: "loyalty_milestone_is", stamps: 8 },
    ];
    for (const r of viejas) expect(ruleFromForm(ruleFormFromRule(r))).toEqual(r);
  });

  it("cambiar a una combinación arranca con dos reglas; volver a una simple conserva los campos", () => {
    const f = withRuleType(emptyRuleForm("tag_has"), "all_of");
    expect(f.subs).toHaveLength(2);
    expect(withRuleType(f, "any_of").subs).toHaveLength(2);
    expect(withRuleType(f, "reward_status").type).toBe("reward_status");
  });

  it("en un caso del Switch: se guarda dentro de `cases` con su id y su nombre", () => {
    const cfg = [
      { id: "a1", label: "Ya lo usó", rule: { type: "any_of", rules: [leafs[0], leafs[1]] } },
      { id: "b2", label: "Vence pronto", rule: leafs[2] },
    ];
    const cases = casesFromConfig(cfg);
    expect(casesToConfig(cases)).toEqual(cfg);
    const parsed = stepCreateSchema.safeParse({ stepType: "switch", config: { cases: casesToConfig(cases) }, positionX: 0, positionY: 0 });
    expect(parsed.success).toBe(true);
  });
});

describe("errores del formulario (antes del esquema)", () => {
  it("una combinación con menos de dos reglas pide más", () => {
    const f = { ...withRuleType(emptyRuleForm(), "all_of"), subs: [] };
    expect(ruleFormErrors(f).rules).toMatch(/al menos dos/);
  });

  it("señala qué regla simple de la combinación está incompleta", () => {
    const f = withRuleType(emptyRuleForm(), "any_of"); // tag_has sin etiqueta + visits_gte válida
    expect(ruleFormErrors(f)).toEqual({ "sub.0": "Elige una etiqueta" });
  });

  it("var_compare pide variable y valor; metric_compare, un entero", () => {
    expect(ruleFormErrors({ ...emptyRuleForm("var_compare") })).toHaveProperty("");
    const sinValor = { ...emptyRuleForm("var_compare"), varKey: "x", varValue: "  " };
    expect(ruleFormErrors(sinValor)).toHaveProperty("value");
    expect(ruleFormErrors({ ...emptyRuleForm("metric_compare"), num: "" })).toHaveProperty("value");
    expect(ruleFormErrors({ ...emptyRuleForm("metric_compare"), num: "3" })).toEqual({});
  });

  it("caseErrors prefija con el caso, incluida una regla simple de una combinación", () => {
    const cases = casesFromConfig([
      { id: "a", label: "A", rule: { type: "tag_has", tagId: "" } },
      { id: "b", label: "B", rule: { type: "all_of", rules: [{ type: "stage_is", stageId: "" }, { type: "visits_gte", visits: 3 }] } },
      { id: "c", label: "C", rule: { type: "stamps_between", min: 6, max: 2 } },
    ]);
    expect(caseErrors(cases)).toEqual({
      "case.0": "Elige una etiqueta",
      "case.1.sub.0": "Elige una etapa",
      "case.2.max": "El máximo debe ser igual o mayor que el mínimo",
    });
  });

  it("relativeRuleKey y withPrefix ubican los errores del esquema bajo su campo", () => {
    expect(relativeRuleKey([])).toBe("");
    expect(relativeRuleKey(["days"])).toBe("days");
    expect(relativeRuleKey(["rules"])).toBe("rules");
    expect(relativeRuleKey(["rules", 1])).toBe("sub.1");
    expect(relativeRuleKey(["rules", 1, "key"])).toBe("sub.1.key");
    expect(withPrefix("case.2", "")).toBe("case.2");
    expect(withPrefix("rule", "sub.0")).toBe("rule.sub.0");
  });

  it("el esquema rechaza lo que el formulario deja pasar solo si es inválido de verdad (8 reglas sí, 9 no)", () => {
    const sub = { type: "visits_gte", visits: 1 };
    expect(conditionRuleSchema.safeParse({ type: "all_of", rules: Array(COMPOUND_MAX_RULES).fill(sub) }).success).toBe(true);
    expect(conditionRuleSchema.safeParse({ type: "all_of", rules: Array(COMPOUND_MAX_RULES + 1).fill(sub) }).success).toBe(false);
    // Sin anidar combinaciones.
    expect(conditionRuleSchema.safeParse({ type: "any_of", rules: [sub, { type: "all_of", rules: [sub, sub] }] }).success).toBe(false);
  });
});

describe("selector y resumen", () => {
  it("todas las reglas están en el selector, cada una en UN solo grupo", () => {
    const grouped = CONDITION_RULE_GROUPS.flatMap((g) => g.rules);
    expect([...grouped].sort()).toEqual([...CONDITION_RULE_TYPES].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
    for (const t of CONDITION_RULE_TYPES) expect(CONDITION_RULE_LABELS[t], t).toBeTruthy();
  });

  it("dentro de una combinación el selector no ofrece otras combinaciones", () => {
    const todas = conditionRuleOptions(true).map((o) => o.value);
    expect(todas).toEqual(expect.arrayContaining(["all_of", "any_of", "benefit_used", "var_compare", "metric_compare", "reward_status"]));
    const simples = conditionRuleOptions(true, undefined, { leafOnly: true }).map((o) => o.value);
    expect(simples).not.toContain("all_of");
    expect(simples).not.toContain("any_of");
    expect(simples).toContain("benefit_used");
  });

  it("isAdvancedRuleType separa las reglas del formulario nuevo de las de siempre", () => {
    for (const t of ["all_of", "any_of", "benefit_used", "var_compare", "metric_compare", "reward_status"]) expect(isAdvancedRuleType(t)).toBe(true);
    for (const t of ["tag_has", "stage_is", "var_equals", "booking_confirmed"]) expect(isAdvancedRuleType(t)).toBe(false);
  });

  it("describeRule las cuenta en una frase legible, y también en la tarjeta del Switch", () => {
    expect(describeRule({ type: "benefit_used", benefit: "birthday", period: "year" })).toBe("Ya aprovechó el descuento de cumpleaños este año");
    expect(describeRule({ type: "var_compare", key: "vence", op: "lte", value: "hoy+7" })).toBe("La variable «vence» es menor o igual que «hoy+7»");
    expect(describeRule({ type: "metric_compare", metric: "visits", op: "gte", value: 3 })).toBe("Sus visitas es mayor o igual que 3");
    expect(describeRule({ type: "reward_status", status: "expired" })).toBe("Sus premios están vencidos");
    expect(describeRule({ type: "any_of", rules: [{ type: "reward_status", status: "valid" }, { type: "visits_gte", visits: 5 }] })).toBe(
      "Se cumple al menos una: Tiene un premio vigente o Tiene al menos 5 visitas"
    );
    const step = describeStep({ stepType: "switch", config: { cases: [{ id: "a", label: "VIP", rule: { type: "all_of", rules: [{ type: "reward_status", status: "valid" }, { type: "visits_gte", visits: 5 }] } }] } });
    expect(step.detail).toContain("VIP: Se cumplen todas:");
  });
});

describe("guardar: condición y Switch con reglas nuevas llegan válidos a la API y al grafo", () => {
  const rule = { type: "all_of", rules: [leafs[0], leafs[2], leafs[4]] };

  it("el paso `condition` con una combinación pasa `stepCreateSchema`", () => {
    const parsed = stepCreateSchema.safeParse({ stepType: "condition", config: { rule, ifTrue: "continue", ifFalse: "stop" }, positionX: 0, positionY: 0 });
    expect(parsed.success).toBe(true);
  });

  it("el grafo con la condición y un Switch de reglas nuevas valida y pasa el esquema del PUT", () => {
    const nodes = [
      { id: "trg", type: "trigger", config: { triggerType: "lead_created", triggerConfig: null }, position: { x: 0, y: 0 } },
      { id: "c", type: "condition", config: { rule }, position: { x: 0, y: 100 } },
      {
        id: "sw",
        type: "switch",
        config: { cases: [{ id: "a1", label: "Vencido", rule: { type: "reward_status", status: "expired" } }] },
        position: { x: 0, y: 200 },
      },
      { id: "t", type: "add_tag", config: { tagId: "tag_1" }, position: { x: 0, y: 300 } },
    ];
    const edges = [
      { source: "trg", target: "c", sourceHandle: "default" },
      { source: "c", target: "sw", sourceHandle: "true" },
      { source: "sw", target: "t", sourceHandle: "case_a1" },
    ];
    const payload = graphPayloadSchema.safeParse({ nodes, edges });
    expect(payload.success).toBe(true);
    const v = validateGraph({ nodes: nodes as never, edges: edges as never });
    expect(v.errors).toEqual([]);
  });

  it("una combinación de una sola regla no se guarda", () => {
    const parsed = stepCreateSchema.safeParse({
      stepType: "condition",
      config: { rule: { type: "all_of", rules: [leafs[0]] } },
      positionX: 0,
      positionY: 0,
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const path = parsed.error.issues[0]!.path;
      expect(relativeRuleKey(path.slice(2))).toBe("rules");
    }
  });
});
