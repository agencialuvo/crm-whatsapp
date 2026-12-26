"use client";

import { useMemo } from "react";
import { ArrowDown, ArrowUp, GitBranch, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { Switch } from "@/components/ui/switch";
import {
  FORM_LIMITS,
  OPERATOR_LABEL,
  QUESTION_TYPES,
  QUESTION_TYPE_LABEL,
  needsValue,
  newOptionValue,
  newQuestionKey,
  operatorsFor,
  questionIssues,
  type ConditionOperator,
  type EventQuestion,
  type QuestionRule,
  type QuestionType,
} from "@/lib/event-form";
import { cn } from "@/lib/utils";

/**
 * Enlaces de reserva (Paso 2) — el editor de preguntas de un evento: agregar, ordenar, editar y borrar, con la
 * condición simple («mostrar / hacer obligatoria solo si…») de cada una. La validación es la MISMA del servidor
 * (`questionIssues`), así que lo que aquí se ve en rojo es lo que el servidor rechazaría.
 */

const isChoice = (t: QuestionType) => t === "single_choice" || t === "multi_choice";
const TYPE_OPTIONS = QUESTION_TYPES.map((t) => ({ value: t, label: QUESTION_TYPE_LABEL[t] }));
const EFFECT_OPTIONS = [
  { value: "show", label: "Mostrar solo si…" },
  { value: "require", label: "Obligatoria solo si…" },
];

function blankQuestion(taken: string[]): EventQuestion {
  return { key: newQuestionKey(taken), type: "text", label: "", help: null, placeholder: null, required: false };
}

/** Al cambiar el tipo se limpian las opciones y las reglas de las demás que dejarían de tener sentido. */
function retype(q: EventQuestion, type: QuestionType): EventQuestion {
  const next: EventQuestion = { ...q, type };
  if (isChoice(type)) {
    next.options = q.options && q.options.length >= 2 ? q.options : [
      { value: newOptionValue(), label: "" },
      { value: newOptionValue(), label: "" },
    ];
  } else delete next.options;
  return next;
}

/** Las reglas de otras preguntas que miraban a `key` y ya no sirven (la borraron o cambió su tipo) se quitan. */
function dropBrokenRules(list: EventQuestion[]): EventQuestion[] {
  const issues = new Set(questionIssues(list).filter((i) => i.path === "rule" && i.key).map((i) => i.key));
  return list.map((q) => (issues.has(q.key) ? { ...q, rule: null } : q));
}

function RuleEditor({ q, earlier, onChange }: { q: EventQuestion; earlier: EventQuestion[]; onChange: (rule: QuestionRule | null) => void }) {
  const rule = q.rule ?? null;
  const source = rule ? earlier.find((e) => e.key === rule.questionKey) : undefined;
  const ops = source ? operatorsFor(source.type) : [];

  if (!rule) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={earlier.length === 0}
        title={earlier.length === 0 ? "Necesitas una pregunta anterior para condicionar esta" : undefined}
        onClick={() => {
          const first = earlier[earlier.length - 1]!;
          const op = operatorsFor(first.type)[0]!;
          onChange({ effect: "show", questionKey: first.key, operator: op, ...defaultValue(first, op) });
        }}
      >
        <GitBranch className="h-3.5 w-3.5" aria-hidden /> Agregar condición
      </Button>
    );
  }

  return (
    <div className="space-y-2 rounded-md bg-subtle p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-text-3">
          <GitBranch className="h-3.5 w-3.5" aria-hidden /> Condición
        </p>
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>
          <X className="h-3.5 w-3.5" aria-hidden /> Quitar
        </Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <SearchSelect
          ariaLabel="Efecto de la condición"
          value={rule.effect}
          onChange={(v) => onChange({ ...rule, effect: v as QuestionRule["effect"] })}
          options={EFFECT_OPTIONS}
        />
        <SearchSelect
          ariaLabel="Pregunta que se mira"
          value={rule.questionKey}
          onChange={(key) => {
            const src = earlier.find((e) => e.key === key);
            if (!src) return;
            const op = operatorsFor(src.type).includes(rule.operator) ? rule.operator : operatorsFor(src.type)[0]!;
            onChange({ effect: rule.effect, questionKey: key, operator: op, ...defaultValue(src, op) });
          }}
          options={earlier.map((e, i) => ({ value: e.key, label: `${i + 1}. ${e.label.trim() || "(sin texto)"}` }))}
        />
        <SearchSelect
          ariaLabel="Operador"
          value={rule.operator}
          onChange={(v) => {
            const op = v as ConditionOperator;
            onChange({ effect: rule.effect, questionKey: rule.questionKey, operator: op, ...(source && needsValue(op) ? defaultValue(source, op, rule.value) : {}) });
          }}
          options={ops.map((o) => ({ value: o, label: OPERATOR_LABEL[o] }))}
        />
        {source && needsValue(rule.operator) && <ValueInput source={source} value={rule.value} onChange={(value) => onChange({ ...rule, value })} />}
      </div>
    </div>
  );
}

/** El valor inicial de la comparación para una pregunta origen (conserva el anterior si todavía sirve). */
function defaultValue(src: EventQuestion, op: ConditionOperator, prev?: QuestionRule["value"]): { value?: QuestionRule["value"] } {
  if (!needsValue(op)) return {};
  if (src.type === "boolean") return { value: typeof prev === "boolean" ? prev : true };
  if (src.type === "number") return { value: typeof prev === "number" ? prev : 0 };
  if (isChoice(src.type)) {
    const keep = (src.options ?? []).find((o) => o.value === prev);
    return { value: keep ? keep.value : ((src.options ?? [])[0]?.value ?? "") };
  }
  return { value: typeof prev === "string" ? prev : "" };
}

function ValueInput({ source, value, onChange }: { source: EventQuestion; value: QuestionRule["value"]; onChange: (v: QuestionRule["value"]) => void }) {
  if (source.type === "boolean") {
    return (
      <SearchSelect
        ariaLabel="Valor"
        value={value === false ? "no" : "si"}
        onChange={(v) => onChange(v === "si")}
        options={[
          { value: "si", label: "Sí" },
          { value: "no", label: "No" },
        ]}
      />
    );
  }
  if (isChoice(source.type)) {
    return (
      <SearchSelect
        ariaLabel="Valor"
        value={typeof value === "string" ? value : ""}
        onChange={onChange}
        options={(source.options ?? []).map((o) => ({ value: o.value, label: o.label.trim() || "(opción sin texto)" }))}
        placeholder="Elige una opción"
      />
    );
  }
  if (source.type === "number") {
    return (
      <Input
        aria-label="Valor"
        inputMode="decimal"
        value={typeof value === "number" ? String(value) : ""}
        onChange={(e) => {
          const n = Number(e.target.value.replace(",", "."));
          onChange(e.target.value.trim() !== "" && Number.isFinite(n) ? n : 0);
        }}
      />
    );
  }
  return <Input aria-label="Valor" maxLength={FORM_LIMITS.optionLabel} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} />;
}

export function EventQuestionsEditor({ questions, onChange }: { questions: EventQuestion[]; onChange: (next: EventQuestion[]) => void }) {
  const issues = useMemo(() => questionIssues(questions), [questions]);
  const issuesOf = (key: string) => issues.filter((i) => i.key === key).map((i) => i.message);
  const update = (i: number, patch: Partial<EventQuestion>) => {
    const next = questions.map((q, idx) => (idx === i ? { ...q, ...patch } : q));
    // Solo al cambiar las OPCIONES se limpian las condiciones que apuntaban a una opción que ya no existe.
    onChange("options" in patch ? dropBrokenRules(next) : next);
  };
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= questions.length) return;
    const next = [...questions];
    [next[i], next[j]] = [next[j]!, next[i]!];
    // Una condición que quedó mirando a una pregunta posterior ya no vale: se avisa en rojo (no se borra en silencio).
    onChange(next);
  };
  const remove = (i: number) => {
    const gone = questions[i]!.key;
    // Las condiciones que miraban a la borrada se quitan (de lo contrario el evento no se podría guardar).
    onChange(questions.filter((_, idx) => idx !== i).map((q) => (q.rule?.questionKey === gone ? { ...q, rule: null } : q)));
  };

  return (
    <div className="space-y-3">
      {questions.length === 0 && (
        <p className="text-sm text-text-3">Sin preguntas extra: el visitante solo deja nombre, WhatsApp, correo y notas.</p>
      )}
      <ol className="space-y-3">
        {questions.map((q, i) => {
          const earlier = questions.slice(0, i);
          const problems = issuesOf(q.key);
          return (
            <li key={q.key} className={cn("space-y-3 rounded-lg border p-3", problems.length > 0 && "border-danger-soft")}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-text-3">Pregunta {i + 1}</span>
                <div className="flex gap-1">
                  <Button type="button" size="sm" variant="ghost" aria-label={`Subir la pregunta ${i + 1}`} disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                  <Button type="button" size="sm" variant="ghost" aria-label={`Bajar la pregunta ${i + 1}`} disabled={i === questions.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                  <Button type="button" size="sm" variant="ghost" aria-label={`Borrar la pregunta ${i + 1}`} onClick={() => remove(i)}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-[1fr_12rem]">
                <Input
                  aria-label={`Texto de la pregunta ${i + 1}`}
                  placeholder="¿Qué quieres preguntar?"
                  maxLength={FORM_LIMITS.label}
                  value={q.label}
                  onChange={(e) => update(i, { label: e.target.value })}
                />
                <SearchSelect
                  ariaLabel={`Tipo de la pregunta ${i + 1}`}
                  value={q.type}
                  onChange={(v) => onChange(dropBrokenRules(questions.map((x, idx) => (idx === i ? retype(x, v as QuestionType) : x))))}
                  options={TYPE_OPTIONS}
                />
              </div>

              {isChoice(q.type) && (
                <div className="space-y-2">
                  {(q.options ?? []).map((o, oi) => (
                    <div key={o.value} className="flex items-center gap-2">
                      <Input
                        aria-label={`Opción ${oi + 1} de la pregunta ${i + 1}`}
                        placeholder={`Opción ${oi + 1}`}
                        maxLength={FORM_LIMITS.optionLabel}
                        value={o.label}
                        onChange={(e) => update(i, { options: (q.options ?? []).map((x, xi) => (xi === oi ? { ...x, label: e.target.value } : x)) })}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`Quitar la opción ${oi + 1}`}
                        disabled={(q.options ?? []).length <= 2}
                        onClick={() => update(i, { options: (q.options ?? []).filter((_, xi) => xi !== oi) })}
                      >
                        <X className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    </div>
                  ))}
                  {(q.options ?? []).length < FORM_LIMITS.maxOptions && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => update(i, { options: [...(q.options ?? []), { value: newOptionValue((q.options ?? []).map((x) => x.value)), label: "" }] })}
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden /> Agregar opción
                    </Button>
                  )}
                </div>
              )}

              <div className="grid gap-2 sm:grid-cols-2">
                <Input aria-label={`Ayuda de la pregunta ${i + 1}`} placeholder="Ayuda (opcional)" maxLength={FORM_LIMITS.help} value={q.help ?? ""} onChange={(e) => update(i, { help: e.target.value })} />
                {(q.type === "text" || q.type === "textarea" || q.type === "number") && (
                  <Input aria-label={`Texto de ejemplo de la pregunta ${i + 1}`} placeholder="Texto de ejemplo (opcional)" maxLength={FORM_LIMITS.placeholder} value={q.placeholder ?? ""} onChange={(e) => update(i, { placeholder: e.target.value })} />
                )}
              </div>

              {q.rule?.effect === "require" ? (
                <p className="text-xs text-text-3">Esta pregunta es obligatoria solo cuando se cumple la condición.</p>
              ) : (
                <label className="flex min-h-9 items-center gap-2 text-sm">
                  <Switch label={`Obligatoria: pregunta ${i + 1}`} checked={q.required} onCheckedChange={(v) => update(i, { required: v })} />
                  Obligatoria
                </label>
              )}

              <RuleEditor q={q} earlier={earlier} onChange={(rule) => update(i, { rule })} />

              {problems.length > 0 && (
                <ul role="alert" className="space-y-0.5 text-sm text-danger-text">
                  {[...new Set(problems)].map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
      {questions.length < FORM_LIMITS.maxQuestions && (
        <Button type="button" size="sm" variant="outline" onClick={() => onChange([...questions, blankQuestion(questions.map((q) => q.key))])}>
          <Plus className="h-3.5 w-3.5" aria-hidden /> Agregar pregunta
        </Button>
      )}
    </div>
  );
}
