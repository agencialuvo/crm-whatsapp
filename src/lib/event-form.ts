import { z } from "zod";

/**
 * Enlaces de reserva — Paso 2: el formulario dinámico de un Tipo de Evento. TODO es puro (sin base ni red) y lo
 * comparten el panel (editor), la página pública (mostrar/ocultar en vivo) y el servidor (revalidación): una sola
 * definición de «qué pregunta se ve y cuál es obligatoria», así el navegador y el servidor nunca discrepan.
 *
 * Una pregunta lleva una `key` ESTABLE (no cambia al editar la etiqueta), un tipo y, opcionalmente, UNA regla:
 *  - `show`: la pregunta solo se muestra si la condición se cumple.
 *  - `require`: la pregunta se muestra siempre, pero solo es obligatoria si la condición se cumple.
 * La condición mira UNA pregunta ANTERIOR (nunca ella misma ni una posterior): sin ciclos por construcción.
 * Una pregunta oculta (o cuya pregunta origen está oculta) cuenta como «sin responder» y su valor se descarta.
 */

export const QUESTION_TYPES = ["text", "textarea", "single_choice", "multi_choice", "boolean", "number"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  text: "Texto corto",
  textarea: "Texto largo",
  single_choice: "Elegir una opción",
  multi_choice: "Elegir varias opciones",
  boolean: "Sí / No",
  number: "Número",
};

export const CONDITION_OPERATORS = ["equals", "not_equals", "includes", "not_includes", "is_answered", "is_empty"] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const OPERATOR_LABEL: Record<ConditionOperator, string> = {
  equals: "es igual a",
  not_equals: "es distinto de",
  includes: "incluye",
  not_includes: "no incluye",
  is_answered: "fue respondida",
  is_empty: "está vacía",
};

export const RULE_EFFECTS = ["show", "require"] as const;
export type RuleEffect = (typeof RULE_EFFECTS)[number];

export const FORM_LIMITS = {
  maxQuestions: 20,
  label: 120,
  help: 200,
  placeholder: 80,
  maxOptions: 15,
  optionLabel: 80,
  textAnswer: 500,
  textareaAnswer: 2000,
  numberAbs: 1_000_000_000,
} as const;

export const QUESTION_KEY_RE = /^[a-z][a-z0-9_]{1,31}$/;

export type QuestionOption = { value: string; label: string };
export type QuestionRule = {
  effect: RuleEffect;
  /** La pregunta ANTERIOR que se mira. */
  questionKey: string;
  operator: ConditionOperator;
  /** Lo que se compara (no aplica a `is_answered` / `is_empty`). */
  value?: string | number | boolean;
};
export type EventQuestion = {
  key: string;
  type: QuestionType;
  label: string;
  help?: string | null;
  placeholder?: string | null;
  required: boolean;
  options?: QuestionOption[];
  rule?: QuestionRule | null;
};

export type AnswerValue = string | number | boolean | string[];
export type Answers = Record<string, AnswerValue | undefined>;

/** Lo que se guarda en la cita: una foto legible (la etiqueta de ese día) de cada respuesta visible y dada. */
export type FormAnswerItem = {
  key: string;
  label: string;
  type: QuestionType;
  value: AnswerValue;
  /** El texto que ve el equipo («Sí», las etiquetas de las opciones elegidas…). */
  display: string;
};

const isChoice = (t: QuestionType) => t === "single_choice" || t === "multi_choice";

/** Los operadores que tienen sentido según el tipo de la pregunta que se mira. */
export function operatorsFor(type: QuestionType): ConditionOperator[] {
  switch (type) {
    case "multi_choice":
      return ["includes", "not_includes", "is_answered", "is_empty"];
    case "boolean":
      return ["equals", "not_equals"];
    default:
      return ["equals", "not_equals", "is_answered", "is_empty"];
  }
}

export const needsValue = (op: ConditionOperator) => op !== "is_answered" && op !== "is_empty";

/** Una clave nueva para una pregunta (estable de por vida). */
export function newQuestionKey(taken: Iterable<string> = []): string {
  const used = new Set(taken);
  for (let i = 0; i < 50; i++) {
    const k = `q_${Math.random().toString(36).slice(2, 8)}`;
    if (QUESTION_KEY_RE.test(k) && !used.has(k)) return k;
  }
  return `q_${Date.now().toString(36)}`;
}

/** Una opción nueva con valor estable (el texto se puede editar sin perder las respuestas ya guardadas). */
export function newOptionValue(taken: Iterable<string> = []): string {
  const used = new Set(taken);
  for (let i = 0; i < 50; i++) {
    const v = `o_${Math.random().toString(36).slice(2, 7)}`;
    if (!used.has(v)) return v;
  }
  return `o_${Date.now().toString(36)}`;
}

/* ============================================================ Definición (panel y servidor) */

export type QuestionIssue = { key: string | null; path: string; message: string };

/**
 * Los problemas de una lista de preguntas (vacío = válida): claves únicas, opciones coherentes y reglas que apuntan
 * a una pregunta ANTERIOR con un operador y un valor que sirvan para su tipo.
 */
export function questionIssues(questions: readonly EventQuestion[]): QuestionIssue[] {
  const out: QuestionIssue[] = [];
  const add = (q: EventQuestion | null, path: string, message: string) => out.push({ key: q?.key ?? null, path, message });
  if (questions.length > FORM_LIMITS.maxQuestions) {
    add(null, "questions", `Máximo ${FORM_LIMITS.maxQuestions} preguntas`);
  }
  const seen = new Map<string, EventQuestion>();
  for (const q of questions) {
    if (seen.has(q.key)) add(q, "key", "Hay dos preguntas con la misma clave");
    const label = q.label.trim();
    if (!label) add(q, "label", "Escribe el texto de la pregunta");

    const optionValues = new Set<string>();
    if (isChoice(q.type)) {
      const options = q.options ?? [];
      if (options.length < 2) add(q, "options", "Agrega al menos dos opciones");
      if (options.length > FORM_LIMITS.maxOptions) add(q, "options", `Máximo ${FORM_LIMITS.maxOptions} opciones`);
      const labels = new Set<string>();
      for (const o of options) {
        if (!o.label.trim()) add(q, "options", "Una opción está vacía");
        if (optionValues.has(o.value)) add(q, "options", "Hay dos opciones con el mismo valor");
        const norm = o.label.trim().toLowerCase();
        if (norm && labels.has(norm)) add(q, "options", "Hay dos opciones con el mismo texto");
        optionValues.add(o.value);
        labels.add(norm);
      }
    } else if (q.options && q.options.length > 0) {
      add(q, "options", "Solo las preguntas de elegir llevan opciones");
    }

    if (q.rule) {
      const src = seen.get(q.rule.questionKey);
      if (q.rule.questionKey === q.key) {
        add(q, "rule", "Una pregunta no puede depender de sí misma");
      } else if (!src) {
        // O no existe, o está DESPUÉS de esta (todavía no se vio): las dos cosas son una referencia inválida.
        add(q, "rule", "La condición debe mirar una pregunta anterior");
      } else {
        const ops = operatorsFor(src.type);
        if (!ops.includes(q.rule.operator)) {
          add(q, "rule", `«${OPERATOR_LABEL[q.rule.operator]}» no sirve para una pregunta de tipo «${QUESTION_TYPE_LABEL[src.type]}»`);
        } else if (needsValue(q.rule.operator)) {
          const v = q.rule.value;
          const ok =
            src.type === "boolean"
              ? typeof v === "boolean"
              : src.type === "number"
                ? typeof v === "number" && Number.isFinite(v)
                : isChoice(src.type)
                  ? typeof v === "string" && (src.options ?? []).some((o) => o.value === v)
                  : typeof v === "string" && v.trim() !== "";
          if (!ok) add(q, "rule", "Elige el valor con el que se compara");
        }
      }
    }
    seen.set(q.key, q);
  }
  return out;
}

const optionSchema = z
  .object({
    value: z.string().regex(/^[a-z0-9_]{1,32}$/, "Valor de opción inválido"),
    label: z.string().trim().max(FORM_LIMITS.optionLabel, "La opción es muy larga"),
  })
  .strict();

const ruleSchema = z
  .object({
    effect: z.enum(RULE_EFFECTS),
    questionKey: z.string().regex(QUESTION_KEY_RE),
    operator: z.enum(CONDITION_OPERATORS),
    value: z.union([z.string().max(FORM_LIMITS.optionLabel), z.number().finite(), z.boolean()]).optional(),
  })
  .strict();

const optionalShort = (max: number) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .optional()
    .transform((v) => (v ? v : null));

const questionSchema = z
  .object({
    key: z.string().regex(QUESTION_KEY_RE, "Clave de pregunta inválida"),
    type: z.enum(QUESTION_TYPES),
    label: z.string().trim().max(FORM_LIMITS.label, "La pregunta es muy larga"),
    help: optionalShort(FORM_LIMITS.help),
    placeholder: optionalShort(FORM_LIMITS.placeholder),
    required: z.boolean(),
    options: z.array(optionSchema).max(FORM_LIMITS.maxOptions).optional(),
    rule: z.union([ruleSchema, z.null()]).optional(),
  })
  .strict();

/** El esquema de la lista completa: forma de cada pregunta + `questionIssues` (claves, opciones y reglas). */
export const questionsSchema = z
  .array(questionSchema)
  .max(FORM_LIMITS.maxQuestions, `Máximo ${FORM_LIMITS.maxQuestions} preguntas`)
  .superRefine((qs, ctx) => {
    for (const i of questionIssues(qs as EventQuestion[])) {
      ctx.addIssue({ code: "custom", message: i.message, path: i.key ? [qs.findIndex((q) => q.key === i.key), i.path] : [] });
    }
  })
  // Un `rule: null` y las opciones vacías de una pregunta que no elige se guardan sin ruido.
  .transform((qs) =>
    qs.map((q) => {
      const { rule, options, ...rest } = q;
      return { ...rest, ...(options && options.length > 0 && { options }), ...(rule && { rule }) } as EventQuestion;
    })
  );

/* ============================================================ Evaluación (navegador y servidor) */

/** ¿La respuesta cuenta como dada? Una cadena en blanco, una lista vacía o `undefined` no. */
export function isAnswered(v: AnswerValue | undefined): boolean {
  if (v === undefined) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.length > 0;
  return true; // número y booleano (incluido `false`) son respuestas
}

/** Evalúa una condición contra la respuesta de su pregunta origen (`undefined` = sin responder / oculta). */
export function evalCondition(rule: Pick<QuestionRule, "operator" | "value">, answer: AnswerValue | undefined): boolean {
  const answered = isAnswered(answer);
  switch (rule.operator) {
    case "is_answered":
      return answered;
    case "is_empty":
      return !answered;
    case "equals":
      return answered && !Array.isArray(answer) && answer === rule.value;
    case "not_equals":
      return !(answered && !Array.isArray(answer) && answer === rule.value);
    case "includes":
      return Array.isArray(answer) && typeof rule.value === "string" && answer.includes(rule.value);
    case "not_includes":
      return !(Array.isArray(answer) && typeof rule.value === "string" && answer.includes(rule.value));
  }
}

export type QuestionState = { visible: boolean; required: boolean };

/**
 * Qué se ve y qué es obligatorio, en orden. La respuesta de una pregunta OCULTA no cuenta para las reglas de las que
 * vienen después (se trata como sin responder).
 */
export function evaluateForm(questions: readonly EventQuestion[], answers: Answers): Map<string, QuestionState> {
  const state = new Map<string, QuestionState>();
  for (const q of questions) {
    let visible = true;
    let required = q.required;
    if (q.rule) {
      const src = state.get(q.rule.questionKey);
      const effective = src?.visible ? answers[q.rule.questionKey] : undefined;
      const holds = evalCondition(q.rule, effective);
      if (q.rule.effect === "show") visible = holds;
      else required = holds; // `require`: la casilla «obligatoria» la manda la condición
    }
    state.set(q.key, { visible, required: visible && required });
  }
  return state;
}

/** Las respuestas sin las de preguntas ocultas (el navegador las limpia al ocultarse). */
export function pruneAnswers(questions: readonly EventQuestion[], answers: Answers): Answers {
  const state = evaluateForm(questions, answers);
  const out: Answers = {};
  for (const q of questions) if (state.get(q.key)?.visible && answers[q.key] !== undefined) out[q.key] = answers[q.key];
  return out;
}

/* ============================================================ Validación de respuestas */

export type FormResult =
  | { ok: true; items: FormAnswerItem[]; answers: Answers }
  | { ok: false; errors: Record<string, string> };

/** Normaliza lo escrito en una caja (`""` = sin responder) al valor tipado de la pregunta, o `error`. */
function normalizeValue(q: EventQuestion, raw: unknown): { value?: AnswerValue; error?: string } {
  if (raw === undefined || raw === null) return {};
  switch (q.type) {
    case "text":
    case "textarea": {
      if (typeof raw !== "string") return { error: "Respuesta inválida" };
      const v = raw.trim();
      const max = q.type === "text" ? FORM_LIMITS.textAnswer : FORM_LIMITS.textareaAnswer;
      if (v.length > max) return { error: `Máximo ${max} caracteres` };
      return v ? { value: v } : {};
    }
    case "number": {
      if (raw === "") return {};
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim().replace(",", ".")) : Number.NaN;
      if (typeof raw === "string" && raw.trim() === "") return {};
      if (!Number.isFinite(n) || Math.abs(n) > FORM_LIMITS.numberAbs) return { error: "Escribe un número válido" };
      return { value: n };
    }
    case "boolean": {
      if (raw === "") return {};
      if (typeof raw !== "boolean") return { error: "Responde sí o no" };
      return { value: raw };
    }
    case "single_choice": {
      if (raw === "") return {};
      if (typeof raw !== "string" || !(q.options ?? []).some((o) => o.value === raw)) return { error: "Elige una de las opciones" };
      return { value: raw };
    }
    case "multi_choice": {
      if (!Array.isArray(raw)) return { error: "Elige entre las opciones" };
      const allowed = new Set((q.options ?? []).map((o) => o.value));
      if (!raw.every((x) => typeof x === "string" && allowed.has(x))) return { error: "Elige entre las opciones" };
      const unique = [...new Set(raw as string[])];
      return unique.length ? { value: unique } : {};
    }
  }
}

function displayOf(q: EventQuestion, v: AnswerValue): string {
  if (typeof v === "boolean") return v ? "Sí" : "No";
  if (typeof v === "number") return String(v);
  const label = (val: string) => (q.options ?? []).find((o) => o.value === val)?.label ?? val;
  if (Array.isArray(v)) return v.map(label).join(", ");
  return isChoice(q.type) ? label(v) : v;
}

/**
 * Revalida el formulario COMPLETO contra la definición actual: ignora lo que no es de ninguna pregunta o está oculto,
 * rechaza lo que no cuadra con el tipo o las opciones y exige lo visible y obligatorio. Devuelve la foto que se guarda.
 */
export function resolveForm(questions: readonly EventQuestion[], raw: unknown): FormResult {
  const input: Record<string, unknown> =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const errors: Record<string, string> = {};
  // Las respuestas se normalizan primero (un valor mal tipado de una pregunta oculta no estorba, pero sí cuenta aquí).
  const typed: Answers = {};
  const typeErrors: Record<string, string> = {};
  for (const q of questions) {
    const r = normalizeValue(q, input[q.key]);
    if (r.error) typeErrors[q.key] = r.error;
    else if (r.value !== undefined) typed[q.key] = r.value;
  }
  const state = evaluateForm(questions, typed);
  const items: FormAnswerItem[] = [];
  const answers: Answers = {};
  for (const q of questions) {
    const st = state.get(q.key)!;
    if (!st.visible) continue;
    if (typeErrors[q.key]) {
      errors[q.key] = typeErrors[q.key]!;
      continue;
    }
    const v = typed[q.key];
    if (v === undefined) {
      if (st.required) errors[q.key] = "Esta respuesta es obligatoria";
      continue;
    }
    answers[q.key] = v;
    items.push({ key: q.key, label: q.label, type: q.type, value: v, display: displayOf(q, v) });
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, items, answers };
}

/** Lo que se guarda en `booking.form_answers` (se vuelve a leer con tolerancia: es JSON de la base). */
export function parseStoredAnswers(raw: unknown): FormAnswerItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const o = x as Record<string, unknown>;
    if (typeof o.key !== "string" || typeof o.label !== "string" || typeof o.display !== "string") return [];
    return [{ key: o.key, label: o.label, type: o.type as QuestionType, value: o.value as AnswerValue, display: o.display }];
  });
}

/** El cuerpo `answers` del POST público: un objeto de pocas claves (el resto lo valida `resolveForm`). */
export const answersBodySchema = z
  .record(z.string().max(40), z.unknown())
  .refine((r) => Object.keys(r).length <= FORM_LIMITS.maxQuestions * 2, "Demasiadas respuestas")
  .optional();
