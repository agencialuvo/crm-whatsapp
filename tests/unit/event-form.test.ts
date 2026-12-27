import { describe, expect, it } from "vitest";
import {
  evaluateForm,
  operatorsFor,
  parseStoredAnswers,
  pruneAnswers,
  questionIssues,
  questionsSchema,
  resolveForm,
  type EventQuestion,
} from "@/lib/event-form";
import { eventTypeCreateSchema, publicBookSchema } from "@/lib/event-types";

/**
 * Enlaces de reserva (Paso 2): la definición del formulario, sus condiciones y la revalidación de respuestas. Es el
 * MISMO código que corre en el navegador (mostrar/ocultar) y en el servidor (rechazar), así que aquí se prueba una vez.
 */

const q = (key: string, over: Partial<EventQuestion> = {}): EventQuestion => ({
  key,
  type: "text",
  label: `Pregunta ${key}`,
  required: false,
  ...over,
});
const OPTS = [
  { value: "o_a", label: "Primera vez" },
  { value: "o_b", label: "Ya vine antes" },
];

describe("definición: reglas y referencias", () => {
  it("una lista sin reglas es válida", () => {
    expect(questionIssues([q("q_uno"), q("q_dos")])).toEqual([]);
  });
  it("una pregunta no puede depender de sí misma ni de una posterior ni de una inexistente", () => {
    const self = q("q_uno", { rule: { effect: "show", questionKey: "q_uno", operator: "is_answered" } });
    expect(questionIssues([self])[0]?.message).toMatch(/sí misma/);
    const forward = [q("q_uno", { rule: { effect: "show", questionKey: "q_dos", operator: "is_answered" } }), q("q_dos")];
    expect(questionIssues(forward)[0]?.message).toMatch(/anterior/);
    const missing = [q("q_uno", { rule: { effect: "show", questionKey: "q_zzz", operator: "is_answered" } })];
    expect(questionIssues(missing)[0]?.message).toMatch(/anterior/);
  });
  it("dos ciclos A→B y B→A son imposibles: uno de los dos apunta hacia adelante", () => {
    const cycle = [
      q("q_a", { rule: { effect: "show", questionKey: "q_b", operator: "is_answered" } }),
      q("q_b", { rule: { effect: "show", questionKey: "q_a", operator: "is_answered" } }),
    ];
    expect(questionIssues(cycle).length).toBeGreaterThan(0);
  });
  it("el operador y el valor deben servir para el tipo de la pregunta origen", () => {
    expect(operatorsFor("multi_choice")).toContain("includes");
    expect(operatorsFor("boolean")).not.toContain("includes");
    const bad = [q("q_a", { type: "boolean" }), q("q_b", { rule: { effect: "show", questionKey: "q_a", operator: "includes", value: "x" } })];
    expect(questionIssues(bad)[0]?.message).toMatch(/no sirve/);
    const noValue = [q("q_a", { type: "single_choice", options: OPTS }), q("q_b", { rule: { effect: "show", questionKey: "q_a", operator: "equals", value: "o_zzz" } })];
    expect(questionIssues(noValue)[0]?.message).toMatch(/valor/);
  });
  it("las preguntas de elegir exigen 2+ opciones distintas y las demás no llevan opciones", () => {
    expect(questionIssues([q("q_a", { type: "single_choice", options: [OPTS[0]!] })]).length).toBeGreaterThan(0);
    expect(questionIssues([q("q_a", { type: "single_choice", options: [OPTS[0]!, { value: "o_x", label: "primera vez" }] })]).length).toBeGreaterThan(0);
    expect(questionIssues([q("q_a", { options: OPTS })]).length).toBeGreaterThan(0);
  });
  it("claves duplicadas y etiquetas vacías se rechazan; el esquema las reporta", () => {
    expect(questionIssues([q("q_a"), q("q_a")]).length).toBeGreaterThan(0);
    expect(questionsSchema.safeParse([q("q_a", { label: "  " })]).success).toBe(false);
    expect(questionsSchema.safeParse(Array.from({ length: 21 }, (_, i) => q(`q_${i}x`))).success).toBe(false);
  });
  it("el evento acepta `questions` (por defecto vacío) y el POST acepta `answers`", () => {
    expect(eventTypeCreateSchema.parse({ name: "Consulta" }).questions).toEqual([]);
    expect(eventTypeCreateSchema.safeParse({ name: "Consulta", questions: [q("q_a", { rule: { effect: "show", questionKey: "q_a", operator: "is_answered" } })] }).success).toBe(false);
    const ok = publicBookSchema.safeParse({ startUtc: "2026-10-19T14:00:00.000Z", visitor: { name: "Ana Pérez", phone: "51999888777" }, answers: { q_a: "hola" } });
    expect(ok.success).toBe(true);
  });
});

describe("condiciones: mostrar y obligar", () => {
  const form: EventQuestion[] = [
    q("q_tipo", { type: "single_choice", options: OPTS, required: true }),
    q("q_motivo", { type: "textarea", required: true, rule: { effect: "show", questionKey: "q_tipo", operator: "equals", value: "o_b" } }),
    q("q_urgente", { type: "boolean", rule: { effect: "show", questionKey: "q_tipo", operator: "is_answered" } }),
    q("q_aviso", { type: "text", rule: { effect: "require", questionKey: "q_urgente", operator: "equals", value: true } }),
    q("q_extras", { type: "multi_choice", options: OPTS, rule: { effect: "show", questionKey: "q_motivo", operator: "is_answered" } }),
  ];
  it("sin respuestas solo se ve lo incondicional", () => {
    const s = evaluateForm(form, {});
    expect([...s].filter(([, v]) => v.visible).map(([k]) => k)).toEqual(["q_tipo", "q_aviso"]);
    expect(s.get("q_tipo")).toEqual({ visible: true, required: true });
    expect(s.get("q_aviso")).toEqual({ visible: true, required: false });
  });
  it("show: aparece al cumplirse; require: siempre visible, obligatoria solo al cumplirse", () => {
    const s = evaluateForm(form, { q_tipo: "o_b", q_urgente: true });
    expect(s.get("q_motivo")).toEqual({ visible: true, required: true });
    expect(s.get("q_aviso")).toEqual({ visible: true, required: true });
    expect(evaluateForm(form, { q_tipo: "o_b", q_urgente: false }).get("q_aviso")?.required).toBe(false);
  });
  it("una pregunta oculta cuenta como sin responder para las reglas siguientes", () => {
    // q_extras mira a q_motivo; si q_motivo se oculta, su respuesta vieja ya no la muestra.
    const s = evaluateForm(form, { q_tipo: "o_a", q_motivo: "texto viejo" });
    expect(s.get("q_motivo")?.visible).toBe(false);
    expect(s.get("q_extras")?.visible).toBe(false);
  });
  it("pruneAnswers descarta lo oculto", () => {
    expect(pruneAnswers(form, { q_tipo: "o_a", q_motivo: "viejo", q_urgente: false })).toEqual({ q_tipo: "o_a", q_urgente: false });
  });
  it("incluye / no incluye sobre selección múltiple y vacío / respondida", () => {
    const f: EventQuestion[] = [
      q("q_m", { type: "multi_choice", options: OPTS }),
      q("q_si", { rule: { effect: "show", questionKey: "q_m", operator: "includes", value: "o_a" } }),
      q("q_no", { rule: { effect: "show", questionKey: "q_m", operator: "not_includes", value: "o_a" } }),
      q("q_vacia", { rule: { effect: "show", questionKey: "q_m", operator: "is_empty" } }),
    ];
    const vis = (a: Record<string, string[]>) => [...evaluateForm(f, a)].filter(([, v]) => v.visible).map(([k]) => k);
    expect(vis({})).toEqual(["q_m", "q_no", "q_vacia"]);
    expect(vis({ q_m: ["o_a"] })).toEqual(["q_m", "q_si"]);
    expect(vis({ q_m: ["o_b"] })).toEqual(["q_m", "q_no"]);
  });
});

describe("resolveForm: la revalidación del servidor", () => {
  const form: EventQuestion[] = [
    q("q_tipo", { type: "single_choice", options: OPTS, required: true, label: "¿Vienes por primera vez?" }),
    q("q_motivo", { type: "textarea", required: true, rule: { effect: "show", questionKey: "q_tipo", operator: "equals", value: "o_b" } }),
    q("q_edad", { type: "number" }),
    q("q_alergia", { type: "boolean" }),
  ];
  it("exige lo visible y obligatorio, y NO lo oculto", () => {
    const missing = resolveForm(form, {});
    expect(missing).toEqual({ ok: false, errors: { q_tipo: "Esta respuesta es obligatoria" } });
    // «Primera vez» oculta q_motivo (obligatoria): no se exige.
    expect(resolveForm(form, { q_tipo: "o_a" }).ok).toBe(true);
    // «Ya vine antes» la muestra y la exige.
    expect(resolveForm(form, { q_tipo: "o_b" })).toEqual({ ok: false, errors: { q_motivo: "Esta respuesta es obligatoria" } });
  });
  it("rechaza valores que no cuadran con el tipo o las opciones", () => {
    expect(resolveForm(form, { q_tipo: "o_zzz" })).toMatchObject({ ok: false, errors: { q_tipo: expect.any(String) } });
    expect(resolveForm(form, { q_tipo: "o_a", q_edad: "abc" })).toMatchObject({ ok: false, errors: { q_edad: expect.any(String) } });
    expect(resolveForm(form, { q_tipo: "o_a", q_alergia: "sí" })).toMatchObject({ ok: false, errors: { q_alergia: expect.any(String) } });
    expect(resolveForm(form, { q_tipo: "o_a", q_edad: 1e12 }).ok).toBe(false);
  });
  it("ignora claves desconocidas y descarta el valor de una pregunta oculta (aunque venga mal tipado)", () => {
    const r = resolveForm(form, { q_tipo: "o_a", q_motivo: 12345, fantasma: "x" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items.map((i) => i.key)).toEqual(["q_tipo"]);
  });
  it("devuelve la foto legible con la etiqueta de hoy y el texto de las opciones", () => {
    const r = resolveForm(form, { q_tipo: "o_b", q_motivo: "  dolor  ", q_edad: "34,5", q_alergia: false });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.items).toEqual([
        { key: "q_tipo", label: "¿Vienes por primera vez?", type: "single_choice", value: "o_b", display: "Ya vine antes" },
        { key: "q_motivo", label: "Pregunta q_motivo", type: "textarea", value: "dolor", display: "dolor" },
        { key: "q_edad", label: "Pregunta q_edad", type: "number", value: 34.5, display: "34.5" },
        { key: "q_alergia", label: "Pregunta q_alergia", type: "boolean", value: false, display: "No" },
      ]);
    }
  });
  it("una opcional vacía no se guarda; la selección múltiple se deduplica", () => {
    const f = [q("q_m", { type: "multi_choice", options: OPTS }), q("q_t")];
    const r = resolveForm(f, { q_m: ["o_a", "o_a", "o_b"], q_t: "   " });
    expect(r.ok && r.items).toEqual([{ key: "q_m", label: "Pregunta q_m", type: "multi_choice", value: ["o_a", "o_b"], display: "Primera vez, Ya vine antes" }]);
    expect(resolveForm(f, { q_m: ["o_x"] }).ok).toBe(false);
  });
  it("sin definición, cualquier cosa que llegue se ignora", () => {
    expect(resolveForm([], { a: 1 })).toEqual({ ok: true, items: [], answers: {} });
    expect(resolveForm([], null)).toEqual({ ok: true, items: [], answers: {} });
  });
});

describe("lectura de lo guardado", () => {
  it("tolera JSON roto de la base", () => {
    expect(parseStoredAnswers(null)).toEqual([]);
    expect(parseStoredAnswers([{ key: "a", label: "A", type: "text", value: "x", display: "x" }, 7, { key: 1 }])).toHaveLength(1);
  });
});
