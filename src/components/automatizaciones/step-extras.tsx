"use client";

import { useRef } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect, type SearchSelectOption } from "@/components/ui/search-select";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/negocio/fields";
import {
  BENEFIT_LABELS,
  METRIC_LABELS,
  OP_LABELS,
  PERIOD_LABELS,
  REWARD_STATUS_LABELS,
  conditionRuleOptions,
  isCompoundRuleType,
} from "@/lib/automation-dto";
import { CODE_JS_MAX_CHARS, COMPOUND_MAX_RULES, SWITCH_MAX_CASES } from "@/lib/automation";
import { newCaseId } from "@/lib/automation-canvas";
import { DATE_VARIABLES } from "@/lib/automation-dates";
import { UndefinedVarsNotice, VariablePicker } from "@/components/automatizaciones/variable-picker";
import type { CustomVar } from "@/lib/automation-variables";

/**
 * Automatizaciones — los formularios de los pasos del Paso 3: «Establecer variable», «Código JavaScript», «Switch» y la
 * regla «una variable vale…». Aparte de `step-dialog.tsx` (que ya es enorme); reciben su estado por props y no saben nada
 * de la API: el diálogo arma la configuración y el esquema compartido la valida.
 */

const toNumber = (text: string): number => (text.trim() === "" ? Number.NaN : Number(text.trim()));

/* ─── Regla «una variable del flujo vale…» (la usan «Condición» y los casos del Switch) ─── */

export function VarEqualsFields({
  varKey,
  varValue,
  onKey,
  onValue,
  error,
  disabled,
  idPrefix,
}: {
  varKey: string;
  varValue: string;
  onKey: (v: string) => void;
  onValue: (v: string) => void;
  error?: string;
  disabled?: boolean;
  idPrefix: string;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Variable" required htmlFor={`${idPrefix}-key`} error={error} hint="La que dejó «Establecer variable» o «Código JavaScript».">
        <Input
          id={`${idPrefix}-key`}
          value={varKey}
          maxLength={32}
          placeholder="plan"
          autoComplete="off"
          aria-invalid={!!error}
          disabled={disabled}
          onChange={(e) => onKey(e.target.value.toLowerCase())}
        />
      </Field>
      <Field label="Vale" htmlFor={`${idPrefix}-value`} hint="Texto exacto (sin vacío = «sin definir»).">
        <Input id={`${idPrefix}-value`} value={varValue} maxLength={500} autoComplete="off" disabled={disabled} onChange={(e) => onValue(e.target.value)} />
      </Field>
    </div>
  );
}

/* ─── Establecer variable ─── */

export function SetVarFields({
  varLabel,
  onLabel,
  keyTouched,
  triggerType,
  priorVars,
  varKey,
  varValue,
  onKey,
  onValue,
  errors,
  disabled,
}: {
  /** El nombre legible («Plan contratado»): es el nombre del paso y la etiqueta con la que se ofrece la variable. */
  varLabel: string;
  onLabel: (v: string) => void;
  /** ¿La clave ya se ajustó a mano? Si no, sigue al nombre legible. */
  keyTouched: boolean;
  triggerType: string;
  /** Lo que fijan los pasos anteriores: se ofrece en «Insertar variable» del valor. */
  priorVars: readonly CustomVar[];
  varKey: string;
  varValue: string;
  onKey: (v: string) => void;
  onValue: (v: string) => void;
  errors: Record<string, string>;
  disabled?: boolean;
}) {
  const valueRef = useRef<HTMLInputElement>(null);
  const clave = varKey.trim();
  return (
    <>
      <Field label="Nombre de la variable" htmlFor="step-var-label" hint="Como tú la reconoces. Ej.: Plan contratado, Puntos extra.">
        <Input
          id="step-var-label"
          value={varLabel}
          maxLength={120}
          placeholder="Plan contratado"
          autoComplete="off"
          disabled={disabled}
          onChange={(e) => onLabel(e.target.value)}
        />
      </Field>
      <Field
        label="Clave"
        required
        htmlFor="step-var-key"
        error={errors.key}
        hint={keyTouched ? "Minúsculas, números y _ (hasta 32); empieza con una letra." : "Se arma sola con el nombre; puedes cambiarla. Minúsculas, números y _ (hasta 32)."}
      >
        <Input
          id="step-var-key"
          value={varKey}
          maxLength={32}
          placeholder="plan_contratado"
          autoComplete="off"
          aria-invalid={!!errors.key}
          disabled={disabled}
          onChange={(e) => onKey(e.target.value.toLowerCase())}
        />
      </Field>
      <Field label="Valor" htmlFor="step-var-value" error={errors.value} hint="Texto fijo o armado con otras variables, por ejemplo «Cliente {{nombre}}». Vacío = borrar el valor.">
        <Input
          id="step-var-value"
          ref={valueRef}
          value={varValue}
          maxLength={500}
          placeholder="Cliente {{nombre}}"
          autoComplete="off"
          aria-invalid={!!errors.value}
          disabled={disabled}
          onChange={(e) => onValue(e.target.value)}
        />
        <div className="mt-1.5">
          <VariablePicker
            triggerType={triggerType}
            priorVars={priorVars}
            getTarget={() => valueRef.current}
            value={varValue}
            onChange={onValue}
            maxLength={500}
            disabled={disabled}
          />
        </div>
      </Field>
      <UndefinedVarsNotice texts={[varValue]} known={new Set(priorVars.map((v) => v.key))} />
      <div className="space-y-2 rounded-md border bg-subtle px-3 py-2 text-xs text-text-2">
        <p>
          Los pasos que vienen después la usan con el botón «Insertar variable» (aparece en «Mis variables») o escribiendo{" "}
          <code className="rounded bg-card px-1">{`{{vars.${clave || "plan_contratado"}}}`}</code>. También sirve en la regla «Una
          variable del flujo vale…» de una Condición o un Switch. Si no está definida se lee como vacío. Cada flujo guarda hasta 20
          variables.
        </p>
        <p className="font-medium text-text-1">Fechas que se calculan solas (con la fecha de tu negocio):</p>
        <ul className="space-y-0.5">
          {DATE_VARIABLES.map((d) => (
            <li key={d.key}>
              <code className="rounded bg-card px-1">{d.key}</code> {d.label}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

/* ─── Código JavaScript ─── */

export function CodeJsFields({
  code,
  onCode,
  error,
  disabled,
}: {
  code: string;
  onCode: (v: string) => void;
  error?: string;
  disabled?: boolean;
}) {
  return (
    <>
      <Field label="Código" required htmlFor="step-code" error={error} hint={`El cuerpo de una función que recibe «input» y devuelve { vars: { clave: valor } }. Hasta ${CODE_JS_MAX_CHARS} caracteres.`}>
        <Textarea
          id="step-code"
          value={code}
          rows={10}
          spellCheck={false}
          autoComplete="off"
          maxLength={CODE_JS_MAX_CHARS}
          aria-invalid={!!error}
          disabled={disabled}
          className="font-mono text-xs"
          onChange={(e) => onCode(e.target.value)}
        />
      </Field>
      <div className="rounded-md border bg-subtle px-3 py-2 text-xs text-text-2">
        <p className="font-medium text-foreground">Cómo corre</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          <li>
            En un intérprete aislado: <strong>sin red, sin base de datos, sin archivos y sin claves</strong> del sistema.
          </li>
          <li>
            Recibe <code>input</code> = {"{ now, contact: { name, tagIds, stageId }, context, vars }"}.
          </li>
          <li>Devuelve solo <code>vars</code> (texto, número, sí/no o null para borrar). Los pasos siguientes la leen con {"{{vars.clave}}"}.</li>
          <li>Tope de 0,5 s y 8 MB. <code>Date</code> y <code>Math.random</code> no están disponibles, para que repetir el paso dé lo mismo.</li>
          <li>Si el código falla, el paso falla a la vista en el historial y no se reintenta.</li>
        </ul>
      </div>
    </>
  );
}

/* ─── Switch y reglas de Condición: el formulario de UNA regla (simple o combinación Y / O) ─── */

/** Una regla simple tal como se edita: todo texto (los números se validan al armar la configuración). */
export type LeafForm = {
  type: string;
  tagId: string;
  stageId: string;
  days: string;
  /** `visits_gte`: visitas acumuladas. */
  visits: string;
  stamps: string;
  /** `stamps_between`: el rango (ambos incluidos). */
  min: string;
  max: string;
  /** `var_equals` y `var_compare`: la variable y el valor. */
  varKey: string;
  varValue: string;
  /** `benefit_used`: qué beneficio y en qué periodo. */
  benefit: string;
  period: string;
  /** `var_compare` y `metric_compare`: el operador. */
  op: string;
  /** `metric_compare`: el dato del contacto y el número. */
  metric: string;
  num: string;
  /** `reward_status`. */
  status: string;
};

/** Una regla del formulario: simple, o una combinación (`all_of` / `any_of`) con sus reglas simples en `subs`. */
export type RuleForm = LeafForm & { subs: LeafForm[] };

/** Un caso del Switch: su id, su nombre y su regla. */
export type CaseForm = RuleForm & { id: string; label: string };

export const emptyLeaf = (type = "tag_has"): LeafForm => ({
  type,
  tagId: "",
  stageId: "",
  days: "30",
  visits: "5",
  stamps: "5",
  min: "1",
  max: "4",
  varKey: "",
  varValue: "",
  benefit: "loyalty_reward",
  period: "month",
  op: "gte",
  metric: "visits",
  num: "1",
  status: "valid",
});

export const emptyRuleForm = (type = "tag_has"): RuleForm => withRuleType({ ...emptyLeaf(type), subs: [] }, type);

/** Cambia el tipo de la regla; una combinación arranca con dos reglas simples para que ya sea válida de forma. */
export function withRuleType(f: RuleForm, type: string): RuleForm {
  const subs = isCompoundRuleType(type) && f.subs.length < 2 ? [emptyLeaf("tag_has"), emptyLeaf("visits_gte")] : f.subs;
  return { ...f, type, subs };
}

const emptyCase = (existing: readonly string[], n: number): CaseForm => ({
  ...emptyRuleForm(),
  id: newCaseId(existing),
  label: `Caso ${n}`,
});

const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
const numStr = (v: unknown, d: string) => (typeof v === "number" ? String(v) : d);

/** La configuración de una regla simple → el formulario. */
export function leafFromRule(rule: Record<string, unknown> | null | undefined): LeafForm {
  const r = rule ?? {};
  const d = emptyLeaf(str(r.type, "tag_has"));
  return {
    type: d.type,
    tagId: str(r.tagId, d.tagId),
    stageId: str(r.stageId, d.stageId),
    days: numStr(r.days, d.days),
    visits: numStr(r.visits, d.visits),
    stamps: numStr(r.stamps, d.stamps),
    min: numStr(r.min, d.min),
    max: numStr(r.max, d.max),
    varKey: str(r.key, d.varKey),
    varValue: str(r.value, d.varValue),
    benefit: str(r.benefit, d.benefit),
    period: str(r.period, d.period),
    op: str(r.op, d.op),
    metric: str(r.metric, d.metric),
    // `metric_compare` guarda `value` como número; `var_compare`, como texto: cada uno va a su campo.
    num: r.type === "metric_compare" ? numStr(r.value, d.num) : d.num,
    status: str(r.status, d.status),
  };
}
/** La configuración de una regla (simple o combinación) → el formulario. */
export function ruleFormFromRule(rule: Record<string, unknown> | null | undefined): RuleForm {
  const subsRaw = (rule as { rules?: unknown } | null | undefined)?.rules;
  const subs = Array.isArray(subsRaw)
    ? subsRaw
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
        .map((x) => leafFromRule(x))
    : [];
  return { ...leafFromRule(rule), subs };
}

/** Los casos guardados en la configuración → el formulario. */
export function casesFromConfig(raw: unknown): CaseForm[] {
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  return raw.map((k, i) => {
    const o = (k ?? {}) as { id?: unknown; label?: unknown; rule?: Record<string, unknown> | null };
    const id = typeof o.id === "string" && o.id && !ids.includes(o.id) ? o.id : newCaseId(ids);
    ids.push(id);
    return { ...ruleFormFromRule(o.rule), id, label: typeof o.label === "string" ? o.label : `Caso ${i + 1}` };
  });
}

/** Una regla simple del formulario tal como la espera el esquema. */
export function leafToRule(k: LeafForm): Record<string, unknown> {
  switch (k.type) {
    case "booking_confirmed":
    case "has_upcoming_booking":
    case "has_confirmed_upcoming_booking":
    case "birthday_today":
      return { type: k.type };
    case "stage_is":
      return { type: k.type, stageId: k.stageId };
    case "visited_within_days":
    case "upcoming_booking_days_lte":
    case "inactive_for_days_gte":
      return { type: k.type, days: toNumber(k.days) };
    case "visits_gte":
      return { type: k.type, visits: toNumber(k.visits) };
    case "stamps_gte":
    case "stamps_remaining_lte":
    case "loyalty_milestone_is":
      return { type: k.type, stamps: toNumber(k.stamps) };
    case "stamps_between":
      return { type: k.type, min: toNumber(k.min), max: toNumber(k.max) };
    case "var_equals":
      return { type: k.type, key: k.varKey.trim(), value: k.varValue };
    case "var_compare":
      return { type: k.type, key: k.varKey.trim(), op: k.op, value: k.varValue.trim() };
    case "metric_compare":
      return { type: k.type, metric: k.metric, op: k.op, value: toNumber(k.num) };
    case "benefit_used":
      return { type: k.type, benefit: k.benefit, period: k.period };
    case "reward_status":
      return { type: k.type, status: k.status };
    default:
      return { type: k.type, tagId: k.tagId };
  }
}

/** La regla del formulario (simple o combinación) tal como la espera el esquema. */
export function ruleFromForm(k: RuleForm): Record<string, unknown> {
  if (isCompoundRuleType(k.type)) return { type: k.type, rules: k.subs.map(leafToRule) };
  return leafToRule(k);
}
export const ruleFromCase = ruleFromForm;

export const casesToConfig = (cases: readonly CaseForm[]): Record<string, unknown>[] =>
  cases.map((k) => ({ id: k.id, label: k.label.trim(), rule: ruleFromForm(k) }));

/** El primer problema de una regla simple que el formulario puede ver antes del esquema (mensajes más claros que los de Zod). */
function leafIssue(k: LeafForm): { key: "" | "max" | "value"; message: string } | null {
  if ((k.type === "tag_has" || k.type === "tag_missing") && !k.tagId) return { key: "", message: "Elige una etiqueta" };
  if (k.type === "stage_is" && !k.stageId) return { key: "", message: "Elige una etapa" };
  if ((k.type === "var_equals" || k.type === "var_compare") && !k.varKey.trim()) return { key: "", message: "Escribe el nombre de la variable" };
  if (k.type === "var_compare" && !k.varValue.trim()) return { key: "value", message: "Escribe con qué comparar (un número, una fecha o «hoy+7»)" };
  if (k.type === "metric_compare" && !Number.isInteger(toNumber(k.num))) return { key: "value", message: "Escribe un número entero" };
  if (k.type === "stamps_between" && toNumber(k.min) > toNumber(k.max)) return { key: "max", message: "El máximo debe ser igual o mayor que el mínimo" };
  return null;
}

/**
 * Los problemas de una regla, con llaves RELATIVAS: `""` (la regla), `max`/`value` (un campo), `rules` (la combinación
 * necesita al menos dos) y `sub.<j>[.campo]` (la regla simple j de una combinación).
 */
export function ruleFormErrors(f: RuleForm): Record<string, string> {
  const found: Record<string, string> = {};
  if (isCompoundRuleType(f.type)) {
    if (f.subs.length < 2) found.rules = "Agrega al menos dos reglas";
    f.subs.forEach((s, j) => {
      const issue = leafIssue(s);
      if (issue) found[`sub.${j}${issue.key ? `.${issue.key}` : ""}`] = issue.message;
    });
    return found;
  }
  const issue = leafIssue(f);
  if (issue) found[issue.key] = issue.message;
  return found;
}

/** Une una llave relativa a su prefijo (`case.2`, `rule`). */
export const withPrefix = (prefix: string, rel: string) => (rel ? `${prefix}.${rel}` : prefix);

/**
 * La llave relativa de un error de Zod dentro de una regla: `rest` es la ruta DESPUÉS de `rule`
 * (`[]` → la regla; `["days"]` → `days`; `["rules"]` → `rules`; `["rules", 1, "key"]` → `sub.1.key`).
 */
export function relativeRuleKey(rest: readonly (string | number)[]): string {
  if (rest[0] === "rules") {
    if (typeof rest[1] !== "number") return "rules";
    return typeof rest[2] === "string" ? `sub.${rest[1]}.${rest[2]}` : `sub.${rest[1]}`;
  }
  return typeof rest[0] === "string" ? rest[0] : "";
}

/** Los errores de los casos del Switch: `case.<i>` + la llave relativa. */
export function caseErrors(cases: readonly CaseForm[]): Record<string, string> {
  const found: Record<string, string> = {};
  cases.forEach((k, i) => {
    for (const [rel, message] of Object.entries(ruleFormErrors(k))) found[withPrefix(`case.${i}`, rel)] = message;
  });
  return found;
}

const OP_OPTIONS: SearchSelectOption[] = Object.entries(OP_LABELS).map(([value, label]) => ({ value, label }));
const METRIC_OPTIONS: SearchSelectOption[] = Object.entries(METRIC_LABELS).map(([value, label]) => ({ value, label }));
const BENEFIT_OPTIONS: SearchSelectOption[] = Object.entries(BENEFIT_LABELS).map(([value, label]) => ({ value, label }));
const PERIOD_OPTIONS: SearchSelectOption[] = Object.entries(PERIOD_LABELS).map(([value, label]) => ({ value, label }));
const STATUS_OPTIONS: SearchSelectOption[] = Object.entries(REWARD_STATUS_LABELS).map(([value, label]) => ({ value, label }));

type LeafBodyProps = {
  id: string;
  k: LeafForm;
  patch: (p: Partial<LeafForm>) => void;
  tagOptions: SearchSelectOption[];
  stageOptions: SearchSelectOption[];
  /** El error de la regla (`""`) o de uno de sus campos (`days`, `max`, `value`…). */
  err: (key: string) => string | undefined;
  /** Para los lectores de pantalla: « del caso 2», « de la regla 1». */
  who: string;
  disabled?: boolean;
};

const digits = (v: string) => v.replace(/\D/g, "");

/** Los campos de UNA regla simple, según su tipo. */
function LeafBody({ id, k, patch, tagOptions, stageOptions, err, who, disabled }: LeafBodyProps) {
  return (
    <>
      {(k.type === "tag_has" || k.type === "tag_missing") && (
        <Field label="Etiqueta" required htmlFor={`${id}-tag`} error={err("")}>
          <SearchSelect
            id={`${id}-tag`}
            value={k.tagId}
            onChange={(v) => patch({ tagId: v })}
            options={tagOptions}
            placeholder="Elige una etiqueta"
            searchPlaceholder="Buscar etiqueta…"
            ariaLabel={`Etiqueta${who}`}
            invalid={!!err("")}
            disabled={disabled}
          />
        </Field>
      )}
      {k.type === "stage_is" && (
        <Field label="Etapa" required htmlFor={`${id}-stage`} error={err("")}>
          <SearchSelect
            id={`${id}-stage`}
            value={k.stageId}
            onChange={(v) => patch({ stageId: v })}
            options={stageOptions}
            placeholder="Elige una etapa"
            searchPlaceholder="Buscar etapa…"
            ariaLabel={`Etapa${who}`}
            invalid={!!err("")}
            disabled={disabled}
          />
        </Field>
      )}
      {(k.type === "visited_within_days" || k.type === "upcoming_booking_days_lte" || k.type === "inactive_for_days_gte") && (
        <Field
          label={k.type === "visited_within_days" ? "En los últimos (días)" : k.type === "upcoming_booking_days_lte" ? "Dentro de (días) o menos" : "Sin venir desde hace (días) o más"}
          required
          htmlFor={`${id}-days`}
          error={err("days")}
        >
          <Input id={`${id}-days`} inputMode="numeric" value={k.days} maxLength={4} disabled={disabled} onChange={(e) => patch({ days: digits(e.target.value) })} />
        </Field>
      )}
      {k.type === "visits_gte" && (
        <Field label="Visitas mínimas" required htmlFor={`${id}-visits`} error={err("visits")}>
          <Input id={`${id}-visits`} inputMode="numeric" value={k.visits} maxLength={5} disabled={disabled} onChange={(e) => patch({ visits: digits(e.target.value) })} />
        </Field>
      )}
      {k.type === "stamps_gte" && (
        <Field label="Sellos mínimos" required htmlFor={`${id}-stamps`} error={err("stamps")}>
          <Input id={`${id}-stamps`} inputMode="numeric" value={k.stamps} maxLength={4} disabled={disabled} onChange={(e) => patch({ stamps: digits(e.target.value) })} />
        </Field>
      )}
      {k.type === "stamps_remaining_lte" && (
        <Field label="Le faltan como máximo (sellos)" required htmlFor={`${id}-stamps`} error={err("stamps")}>
          <Input id={`${id}-stamps`} inputMode="numeric" value={k.stamps} maxLength={4} disabled={disabled} onChange={(e) => patch({ stamps: digits(e.target.value) })} />
        </Field>
      )}
      {k.type === "loyalty_milestone_is" && (
        <Field label="Sellos del premio del disparo" required htmlFor={`${id}-stamps`} error={err("stamps")}>
          <Input id={`${id}-stamps`} inputMode="numeric" value={k.stamps} maxLength={4} disabled={disabled} onChange={(e) => patch({ stamps: digits(e.target.value) })} />
        </Field>
      )}
      {k.type === "stamps_between" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Desde (sellos)" required htmlFor={`${id}-min`} error={err("min")}>
            <Input id={`${id}-min`} inputMode="numeric" value={k.min} maxLength={4} disabled={disabled} onChange={(e) => patch({ min: digits(e.target.value) })} />
          </Field>
          <Field label="Hasta (sellos)" required htmlFor={`${id}-max`} error={err("max")}>
            <Input id={`${id}-max`} inputMode="numeric" value={k.max} maxLength={4} disabled={disabled} onChange={(e) => patch({ max: digits(e.target.value) })} />
          </Field>
        </div>
      )}
      {k.type === "var_equals" && (
        <VarEqualsFields
          idPrefix={id}
          varKey={k.varKey}
          varValue={k.varValue}
          onKey={(v) => patch({ varKey: v })}
          onValue={(v) => patch({ varValue: v })}
          error={err("")}
          disabled={disabled}
        />
      )}
      {k.type === "var_compare" && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Variable" required htmlFor={`${id}-key`} error={err("")} hint="La que dejó «Establecer variable» o «Código JavaScript».">
              <Input
                id={`${id}-key`}
                value={k.varKey}
                maxLength={32}
                placeholder="puntos"
                autoComplete="off"
                aria-invalid={!!err("")}
                disabled={disabled}
                onChange={(e) => patch({ varKey: e.target.value.toLowerCase() })}
              />
            </Field>
            <Field label="Se compara así" required htmlFor={`${id}-op`}>
              <SearchSelect id={`${id}-op`} value={k.op} onChange={(v) => patch({ op: v })} options={OP_OPTIONS} searchPlaceholder="Buscar…" ariaLabel={`Operador${who}`} disabled={disabled} />
            </Field>
            <Field label="Con" required htmlFor={`${id}-value`} error={err("value")}>
              <Input
                id={`${id}-value`}
                value={k.varValue}
                maxLength={60}
                placeholder="10, hoy+7, 2026-12-31"
                autoComplete="off"
                aria-invalid={!!err("value")}
                disabled={disabled}
                onChange={(e) => patch({ varValue: e.target.value })}
              />
            </Field>
          </div>
          <p className="rounded-md border bg-subtle px-3 py-2 text-xs text-text-2">
            Los números se comparan como números (10 es mayor que 9) y las fechas <strong>AAAA-MM-DD</strong> como fechas. Para
            fechas puedes escribir <strong>hoy</strong>, <strong>hoy+7</strong> (dentro de 7 días) u <strong>hoy-3</strong> (hace 3
            días), según el día de tu negocio. Con texto solo sirven «es igual a» y «es distinto de». Si la variable no está definida,
            solo se cumple «es distinto de».
          </p>
        </>
      )}
      {k.type === "metric_compare" && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Dato del contacto" required htmlFor={`${id}-metric`}>
              <SearchSelect id={`${id}-metric`} value={k.metric} onChange={(v) => patch({ metric: v })} options={METRIC_OPTIONS} searchPlaceholder="Buscar dato…" ariaLabel={`Dato${who}`} disabled={disabled} />
            </Field>
            <Field label="Se compara así" required htmlFor={`${id}-op`}>
              <SearchSelect id={`${id}-op`} value={k.op} onChange={(v) => patch({ op: v })} options={OP_OPTIONS} searchPlaceholder="Buscar…" ariaLabel={`Operador${who}`} disabled={disabled} />
            </Field>
            <Field label="Con el número" required htmlFor={`${id}-num`} error={err("value")}>
              <Input id={`${id}-num`} inputMode="numeric" value={k.num} maxLength={5} aria-invalid={!!err("value")} disabled={disabled} onChange={(e) => patch({ num: digits(e.target.value) })} />
            </Field>
          </div>
          <p className="rounded-md border bg-subtle px-3 py-2 text-xs text-text-2">
            Si el contacto no tiene ese dato (por ejemplo, nunca vino o no tiene una cita próxima), la regla no se cumple.
          </p>
        </>
      )}
      {k.type === "benefit_used" && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Beneficio" required htmlFor={`${id}-benefit`}>
              <SearchSelect id={`${id}-benefit`} value={k.benefit} onChange={(v) => patch({ benefit: v })} options={BENEFIT_OPTIONS} searchPlaceholder="Buscar…" ariaLabel={`Beneficio${who}`} disabled={disabled} />
            </Field>
            <Field label="Periodo" required htmlFor={`${id}-period`}>
              <SearchSelect id={`${id}-period`} value={k.period} onChange={(v) => patch({ period: v })} options={PERIOD_OPTIONS} searchPlaceholder="Buscar…" ariaLabel={`Periodo${who}`} disabled={disabled} />
            </Field>
          </div>
          <p className="rounded-md border bg-subtle px-3 py-2 text-xs text-text-2">
            Se cumple si el contacto <strong>ya lo aprovechó</strong> en ese periodo (mes o año de tu negocio). Con la salida «No»:
            todavía lo tiene disponible. Un canje de una venta anulada no cuenta.
          </p>
        </>
      )}
      {k.type === "reward_status" && (
        <>
          <Field label="Sus premios" required htmlFor={`${id}-status`}>
            <SearchSelect id={`${id}-status`} value={k.status} onChange={(v) => patch({ status: v })} options={STATUS_OPTIONS} searchPlaceholder="Buscar…" ariaLabel={`Estado de los premios${who}`} disabled={disabled} />
          </Field>
          <p className="rounded-md border bg-subtle px-3 py-2 text-xs text-text-2">
            «Vigente»: tiene un premio alcanzado y sin vencer (o sin plazo). «Vencido»: todos los que alcanzó ya pasaron su plazo. El
            plazo se define por premio en Ajustes → Fidelización.
          </p>
        </>
      )}
    </>
  );
}

/**
 * El cuerpo de una regla: sus campos si es simple, o la lista de reglas simples si es una combinación (`all_of` / `any_of`,
 * de 2 a 8, sin anidar otras). Lo usan los casos del Switch y la Condición (para las reglas avanzadas). `errPrefix` es la
 * llave del error de la regla en `errors` (`case.2`, `rule`).
 */
export function RuleBody({
  id,
  form,
  onChange,
  tagOptions,
  stageOptions,
  isBookingFlow,
  errors,
  errPrefix,
  who,
  disabled,
}: {
  id: string;
  form: RuleForm;
  onChange: (next: RuleForm) => void;
  tagOptions: SearchSelectOption[];
  stageOptions: SearchSelectOption[];
  isBookingFlow: boolean;
  errors: Record<string, string>;
  errPrefix: string;
  who: string;
  disabled?: boolean;
}) {
  if (!isCompoundRuleType(form.type)) {
    return (
      <LeafBody
        id={id}
        k={form}
        patch={(p) => onChange({ ...form, ...p })}
        tagOptions={tagOptions}
        stageOptions={stageOptions}
        err={(key) => errors[withPrefix(errPrefix, key)]}
        who={who}
        disabled={disabled}
      />
    );
  }
  const all = form.type === "all_of";
  const setSub = (j: number, p: Partial<LeafForm>) => onChange({ ...form, subs: form.subs.map((s, x) => (x === j ? { ...s, ...p } : s)) });
  return (
    <div className="space-y-3 rounded-md border bg-subtle p-3">
      <p className="text-xs text-text-2">
        {all
          ? "Se cumple cuando TODAS las reglas de abajo se cumplen."
          : "Se cumple cuando AL MENOS UNA de las reglas de abajo se cumple."}{" "}
        De 2 a {COMPOUND_MAX_RULES} reglas.
      </p>
      {errors[withPrefix(errPrefix, "rules")] && (
        <p role="alert" className="text-xs text-danger-text">
          {errors[withPrefix(errPrefix, "rules")]}
        </p>
      )}
      <ol className="space-y-3">
        {form.subs.map((s, j) => (
          <li key={j} className="space-y-3 rounded-lg border bg-background p-3">
            <div className="flex items-end gap-2">
              <Field label={`Regla ${j + 1}`} htmlFor={`${id}-s${j}-rule`} className="flex-1">
                <SearchSelect
                  id={`${id}-s${j}-rule`}
                  value={s.type}
                  onChange={(v) => setSub(j, { type: v })}
                  options={conditionRuleOptions(isBookingFlow, s.type, { leafOnly: true })}
                  searchPlaceholder="Buscar regla…"
                  ariaLabel={`Regla ${j + 1}${who}`}
                  disabled={disabled}
                />
              </Field>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled || form.subs.length <= 2}
                aria-label={`Quitar la regla ${j + 1}`}
                onClick={() => onChange({ ...form, subs: form.subs.filter((_, x) => x !== j) })}
              >
                <Trash2 className="h-4 w-4 text-danger-text" aria-hidden />
              </Button>
            </div>
            <LeafBody
              id={`${id}-s${j}`}
              k={s}
              patch={(p) => setSub(j, p)}
              tagOptions={tagOptions}
              stageOptions={stageOptions}
              err={(key) => errors[withPrefix(errPrefix, key ? `sub.${j}.${key}` : `sub.${j}`)]}
              who={` de la regla ${j + 1}${who}`}
              disabled={disabled}
            />
          </li>
        ))}
      </ol>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || form.subs.length >= COMPOUND_MAX_RULES}
        onClick={() => onChange({ ...form, subs: [...form.subs, emptyLeaf("tag_has")] })}
      >
        <Plus className="h-4 w-4" aria-hidden />
        Agregar regla{form.subs.length >= COMPOUND_MAX_RULES ? ` (máximo ${COMPOUND_MAX_RULES})` : ""}
      </Button>
    </div>
  );
}

export function SwitchFields({
  cases,
  onChange,
  tagOptions,
  stageOptions,
  isBookingFlow,
  errors,
  disabled,
}: {
  cases: CaseForm[];
  onChange: (next: CaseForm[]) => void;
  tagOptions: SearchSelectOption[];
  stageOptions: SearchSelectOption[];
  isBookingFlow: boolean;
  errors: Record<string, string>;
  disabled?: boolean;
}) {
  const patch = (i: number, p: Partial<CaseForm>) => onChange(cases.map((k, j) => (j === i ? { ...k, ...p } : k)));

  return (
    <>
      <p className="rounded-md border bg-subtle px-3 py-2 text-xs text-text-2">
        Se evalúan los casos <strong>en orden</strong> y el flujo sigue por la salida del primero que se cumpla. Si ninguno se
        cumple, sigue por <strong>«Otro»</strong>. Conecta cada salida del bloque a lo que debe pasar; una salida sin conectar
        termina el flujo.
      </p>
      {errors.cases && (
        <p role="alert" className="text-xs text-danger-text">
          {errors.cases}
        </p>
      )}
      <ol className="space-y-3">
        {cases.map((k, i) => (
          <li key={k.id} className="space-y-3 rounded-lg border bg-background p-3">
            <div className="flex items-end gap-2">
              <Field label={`Caso ${i + 1}`} required htmlFor={`case-${k.id}-label`} className="flex-1" error={errors[`case.${i}.label`]}>
                <Input
                  id={`case-${k.id}-label`}
                  value={k.label}
                  maxLength={40}
                  autoComplete="off"
                  disabled={disabled}
                  aria-invalid={!!errors[`case.${i}.label`]}
                  onChange={(e) => patch(i, { label: e.target.value })}
                />
              </Field>
              <Button type="button" variant="outline" size="sm" disabled={disabled} aria-label={`Quitar el caso ${i + 1}`} onClick={() => onChange(cases.filter((_, j) => j !== i))}>
                <Trash2 className="h-4 w-4 text-danger-text" aria-hidden />
              </Button>
            </div>
            <Field label="Si se cumple que…" htmlFor={`case-${k.id}-rule`}>
              <SearchSelect
                id={`case-${k.id}-rule`}
                value={k.type}
                onChange={(v) => onChange(cases.map((c, j) => (j === i ? { ...withRuleType(c, v), id: c.id, label: c.label } : c)))}
                options={conditionRuleOptions(isBookingFlow, k.type)}
                searchPlaceholder="Buscar regla…"
                ariaLabel={`Regla del caso ${i + 1}`}
                disabled={disabled}
              />
            </Field>
            <RuleBody
              id={`case-${k.id}`}
              form={k}
              onChange={(next) => patch(i, next)}
              tagOptions={tagOptions}
              stageOptions={stageOptions}
              isBookingFlow={isBookingFlow}
              errors={errors}
              errPrefix={`case.${i}`}
              who={` del caso ${i + 1}`}
              disabled={disabled}
            />
          </li>
        ))}
      </ol>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || cases.length >= SWITCH_MAX_CASES}
        onClick={() => onChange([...cases, emptyCase(cases.map((k) => k.id), cases.length + 1)])}
      >
        <Plus className="h-4 w-4" aria-hidden />
        Agregar caso{cases.length >= SWITCH_MAX_CASES ? ` (máximo ${SWITCH_MAX_CASES})` : ""}
      </Button>
    </>
  );
}
