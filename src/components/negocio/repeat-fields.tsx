"use client";

import { Input } from "@/components/ui/input";
import { Field } from "@/components/negocio/fields";
import { MONTH_NAMES } from "@/lib/salon/format";
import type { RepeatInput, RepeatMode } from "@/lib/salon/recurrence";

/** Lo que el formulario guarda de la repetición mientras se llena. */
export type RepeatState = { mode: RepeatMode; untilMonth: string; confirmPast: boolean };

export const NO_REPEAT: RepeatState = { mode: "none", untilMonth: "", confirmPast: false };

/** «Octubre 2026» a partir de AAAA-MM. */
export function monthLabel(month: string): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month} ${month.slice(0, 4)}`;
}

/** El cuerpo que se manda a la API; `null` si no se repite. */
export function repeatPayload(state: RepeatState): RepeatInput | null {
  if (state.mode === "none") return null;
  return {
    mode: state.mode,
    untilMonth: state.mode === "until" ? state.untilMonth || null : null,
    confirmPastStart: state.confirmPast,
  };
}

const OPTIONS: { mode: RepeatMode; title: string; hint: string }[] = [
  { mode: "none", title: "No se repite", hint: "Solo este mes" },
  { mode: "until", title: "Hasta el mes…", hint: "Cada mes hasta el que elijas" },
  { mode: "forever", title: "Hasta detenerlo", hint: "Cada mes, sin fecha de fin" },
];

/**
 * «Repetición» de un gasto FIJO: no se repite, se repite cada mes hasta un mes límite o hasta que se detenga. El mes
 * de inicio es el de la fecha del gasto; si es anterior al mes en curso, hay que confirmar que se crearán los gastos
 * de los meses siguientes hasta hoy.
 */
export function RepeatFields({
  value,
  onChange,
  startMonth,
  currentMonth,
  disabled,
  error,
}: {
  value: RepeatState;
  onChange: (next: RepeatState) => void;
  /** Mes (`AAAA-MM`) de la fecha del gasto. */
  startMonth: string;
  /** Mes en curso del negocio (`AAAA-MM`). */
  currentMonth: string;
  disabled?: boolean;
  error?: string;
}) {
  const pastStart = value.mode !== "none" && startMonth < currentMonth;
  return (
    <div className="space-y-2">
      <Field label="Repetición" htmlFor="exp-repeat" error={error} hint="Un gasto fijo puede crearse solo cada mes, con la misma fecha y monto.">
        <div id="exp-repeat" role="radiogroup" aria-label="Repetición del gasto" className="grid gap-2 sm:grid-cols-3">
          {OPTIONS.map((o) => (
            <button
              key={o.mode}
              type="button"
              role="radio"
              aria-checked={value.mode === o.mode}
              disabled={disabled}
              onClick={() => onChange({ ...value, mode: o.mode })}
              className={`rounded-md border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                value.mode === o.mode ? "border-brand bg-brand-tint" : "hover:bg-row-hover"
              }`}
            >
              <span className="block text-sm font-semibold">{o.title}</span>
              <span className="block text-xs text-text-3">{o.hint}</span>
            </button>
          ))}
        </div>
      </Field>

      {value.mode === "until" && (
        <Field label="Último mes" required htmlFor="exp-repeat-until">
          <Input
            id="exp-repeat-until"
            type="month"
            min={startMonth}
            value={value.untilMonth}
            onChange={(e) => onChange({ ...value, untilMonth: e.target.value })}
            disabled={disabled}
            className="w-48"
          />
        </Field>
      )}

      {pastStart && (
        <label className="flex items-start gap-2 rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
            checked={value.confirmPast}
            onChange={(e) => onChange({ ...value, confirmPast: e.target.checked })}
            disabled={disabled}
          />
          <span>
            Este gasto es de {monthLabel(startMonth)}, un mes anterior. Al repetirlo se crearán los gastos de los meses siguientes
            hasta {monthLabel(currentMonth)}. Confirmo que quiero que se agreguen a esos meses.
          </span>
        </label>
      )}
    </div>
  );
}
