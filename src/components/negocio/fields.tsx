"use client";

import { useEffect, useState } from "react";
import type { ZodIssue } from "zod";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { currencySymbol, durationLabel } from "@/lib/salon/format";
import { cn } from "@/lib/utils";

/** Etiqueta + control + pista o error, con el espaciado de los demás formularios. */
export function Field({
  label,
  htmlFor,
  error,
  hint,
  required,
  className,
  children,
}: {
  label: string;
  htmlFor: string;
  error?: string;
  hint?: string;
  /** Campo obligatorio: la etiqueta lleva un asterisco rojo. */
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor} required={required}>
        {label}
      </Label>
      {children}
      {error ? (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-text-3">{hint}</p>
      ) : null}
    </div>
  );
}

/** Solo dígitos y un punto decimal, con 2 decimales como máximo ("12.50"). */
export function sanitizeDecimal(raw: string): string {
  const text = raw.replace(",", ".").replace(/[^\d.]/g, "");
  const dot = text.indexOf(".");
  if (dot === -1) return text;
  return `${text.slice(0, dot)}.${text.slice(dot + 1).replace(/\./g, "").slice(0, 2)}`;
}

/** Celular peruano de 9 dígitos con espacios: "987654321" → "987 654 321". */
export function formatPhone9(digits: string): string {
  return digits.replace(/\D/g, "").slice(0, 9).replace(/(\d{3})(?=\d)/g, "$1 ");
}

/** Bandera de Perú en SVG (los emojis de bandera no se ven en Windows). */
export function PeruFlag({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 3 2" aria-hidden="true" className={cn("h-4 w-6 shrink-0 rounded-[2px] border border-border", className)}>
      <rect width="3" height="2" fill="#fff" />
      <rect width="1" height="2" fill="#d91023" />
      <rect x="2" width="1" height="2" fill="#d91023" />
    </svg>
  );
}

/**
 * Celular de 9 dígitos con bandera y +51 fijos, escrito como «999 999 999». El estado de
 * quien lo usa guarda solo los dígitos ("987654321").
 */
export function PhoneInput({
  id,
  digits,
  onChange,
  onBlur,
  disabled,
  invalid,
}: {
  id: string;
  digits: string;
  onChange: (digits: string) => void;
  /** Al perder el foco: el momento de avisar si quedó incompleto. */
  onBlur?: () => void;
  disabled?: boolean;
  invalid?: boolean;
}) {
  return (
    <div className="flex">
      <span
        aria-hidden
        className="inline-flex items-center gap-1.5 rounded-l-md border border-r-0 border-input bg-subtle px-2.5 text-sm text-text-2"
      >
        <PeruFlag />
        +51
      </span>
      <Input
        id={id}
        type="tel"
        inputMode="numeric"
        value={formatPhone9(digits)}
        placeholder="999 999 999"
        autoComplete="off"
        disabled={disabled}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 9))}
        onBlur={onBlur}
        className="rounded-l-none"
      />
    </div>
  );
}

const splitDuration = (minutes: string) => {
  const n = Number(minutes);
  if (!minutes.trim() || !Number.isFinite(n)) return { h: "", m: "" };
  // Sin ceros de relleno: 45 min es «45» en minutos y las horas vacías.
  return { h: String(Math.floor(n / 60) || ""), m: String(n % 60 || "") };
};

const DURATION_PRESETS = [15, 30, 45, 60, 90] as const;
const isPreset = (minutes: string) => DURATION_PRESETS.some((p) => String(p) === minutes);

const chipClass = (selected: boolean) =>
  cn(
    "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
    selected ? "border-brand bg-brand-tint text-brand-text" : "text-text-2 hover:bg-accent hover:text-foreground"
  );

/** Cero (o las dos vacías) es «sin duración». */
const joinDuration = (h: string, m: string) => {
  const total = Number(h) * 60 + Number(m);
  return total > 0 ? String(total) : "";
};

/**
 * Duración: atajos para lo habitual y «Otro» (horas y minutos) para lo demás. Hacia fuera sigue siendo «minutos»
 * (texto; vacío = sin duración). No usa `<input type="time">`: una duración no es una hora del día.
 */
export function DurationInput({
  id,
  minutes,
  onChange,
  disabled,
  invalid,
}: {
  id: string;
  minutes: string;
  onChange: (minutes: string) => void;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const [parts, setParts] = useState(() => splitDuration(minutes));
  // «Otro» se queda abierto aunque lo escrito coincida con un atajo: cerrarlo a media palabra estorba.
  const [custom, setCustom] = useState(() => minutes !== "" && !isPreset(minutes));
  const total = Number(minutes);

  // Un valor que llega de fuera se reparte; lo que se está escribiendo («90» en minutos) no se toca hasta salir.
  useEffect(() => {
    setParts((current) => (joinDuration(current.h, current.m) === minutes ? current : splitDuration(minutes)));
  }, [minutes]);

  const box = (key: "h" | "m", unit: string, label: string, inputId: string) => (
    <div className="flex min-w-0 flex-1">
      <Input
        id={inputId}
        inputMode="numeric"
        autoComplete="off"
        aria-label={label}
        value={parts[key]}
        onChange={(e) => {
          const next = { ...parts, [key]: e.target.value.replace(/\D/g, "").slice(0, key === "h" ? 2 : 3) };
          setParts(next);
          onChange(joinDuration(next.h, next.m));
        }}
        // Solo se reordena lo que pasa de una hora («90 min» → 1 h 30).
        onBlur={() => Number(parts.m) >= 60 && setParts(splitDuration(minutes))}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        className="min-w-0 rounded-r-none"
      />
      <span
        aria-hidden
        className="inline-flex items-center rounded-r-md border border-l-0 border-input bg-subtle px-2 text-sm text-text-2"
      >
        {unit}
      </span>
    </div>
  );

  return (
    <div id={id} role="group" aria-label="Duración" className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {["", ...DURATION_PRESETS.map(String)].map((value) => {
          const selected = !custom && minutes === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => {
                setCustom(false);
                onChange(value);
              }}
              className={chipClass(selected)}
            >
              {value === "" ? "Sin definir" : durationLabel(Number(value))}
            </button>
          );
        })}
        <button type="button" aria-pressed={custom} disabled={disabled} onClick={() => setCustom(true)} className={chipClass(custom)}>
          Otro tiempo
        </button>
      </div>

      {custom && (
        <div className="flex max-w-60 gap-2">
          {box("h", "h", "Duración: horas", `${id}-h`)}
          {box("m", "min", "Duración: minutos", `${id}-min`)}
        </div>
      )}

      <p aria-live="polite" className="text-xs text-text-3">
        {minutes === ""
          ? "Sin duración fija: al agendar ocupa el tiempo estándar de la agenda (Ajustes → Calendario)."
          : total < 5 || total > 600
            ? "La duración va de 5 min a 10 h."
            : `Duración: ${durationLabel(total)}`}
      </p>
    </div>
  );
}

/** Campo de monto: el símbolo de la moneda del negocio delante, número decimal. */
export function MoneyInput({
  id,
  value,
  onChange,
  currency,
  disabled,
  invalid,
  readOnly,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  currency: string;
  disabled?: boolean;
  invalid?: boolean;
  /** Se ve y se envía, pero no se edita (a diferencia de `disabled`). */
  readOnly?: boolean;
}) {
  return (
    <div className="flex">
      <span
        aria-hidden
        className="inline-flex min-w-9 items-center justify-center rounded-l-md border border-r-0 border-input bg-subtle px-2 text-sm text-text-2"
      >
        {currencySymbol(currency)}
      </span>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.00"
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(sanitizeDecimal(e.target.value))}
        className={readOnly ? "rounded-l-none bg-subtle text-text-2" : "rounded-l-none"}
      />
    </div>
  );
}

/** Issues de Zod → `{ campo: primer mensaje }` para pintar cada error bajo su campo. */
export function fieldErrors(issues: ZodIssue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? "_");
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}

/** Un entero de un campo de texto; vacío o basura ⇒ `NaN` (el esquema lo rechaza con su mensaje). */
export function toInt(text: string): number {
  return text.trim() === "" ? Number.NaN : Number(text.trim());
}
