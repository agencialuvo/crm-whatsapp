"use client";

import { Input } from "@/components/ui/input";

/** Valores por defecto al encender el margen: «desde el día 25, +7 días». */
export const GRACE_DEFAULT_FROM_DAY = 25;
export const GRACE_DEFAULT_DAYS = 7;

/** Lo que el disparador guarda: los dos números, o ninguno (margen apagado). */
export type BirthdayGrace = { graceFromDay: number; graceDays: number } | null;

/** El margen guardado en `trigger_config`, o `null` si falta alguno de los dos (sin los dos, está apagado). */
export function graceOf(cfg: Record<string, unknown> | null | undefined): BirthdayGrace {
  const from = cfg?.graceFromDay;
  const days = cfg?.graceDays;
  return typeof from === "number" && typeof days === "number" ? { graceFromDay: from, graceDays: days } : null;
}

/**
 * Margen opcional de `{{vigencia}}` para el saludo de cumpleaños: apagado por defecto. Encendido, quien cumple desde el
 * día N del mes recibe un plazo alargado esos días, en vez de un corte brusco a fin de mes. Es de cada flujo: no vale
 * para todos los rubros ni todas las fechas.
 */
export function BirthdayGraceFields({
  grace,
  onChange,
  disabled,
  idPrefix,
}: {
  grace: BirthdayGrace;
  onChange: (next: BirthdayGrace) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const on = grace !== null;
  const num = (raw: string, fallback: number) => (raw.trim() === "" ? fallback : Number(raw));
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={on}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked ? { graceFromDay: GRACE_DEFAULT_FROM_DAY, graceDays: GRACE_DEFAULT_DAYS } : null)}
        />
        <span>
          <span className="font-medium">Dar días extra a los cumpleaños de fin de mes</span>
          <span className="block text-xs text-muted-foreground">
            Sin esto, <code>{"{{vigencia}}"}</code> es el último día del mes del cumpleaños. Con esto, quien cumple desde el día que elijas
            tiene unos días más.
          </span>
        </span>
      </label>
      {grace && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label htmlFor={`${idPrefix}-from`}>Desde el día</label>
          <Input
            id={`${idPrefix}-from`}
            type="number"
            min={1}
            max={31}
            className="w-20"
            value={grace.graceFromDay}
            disabled={disabled}
            onChange={(e) => onChange({ ...grace, graceFromDay: num(e.target.value, GRACE_DEFAULT_FROM_DAY) })}
          />
          <label htmlFor={`${idPrefix}-days`}>del mes, sumar</label>
          <Input
            id={`${idPrefix}-days`}
            type="number"
            min={1}
            max={30}
            className="w-20"
            value={grace.graceDays}
            disabled={disabled}
            onChange={(e) => onChange({ ...grace, graceDays: num(e.target.value, GRACE_DEFAULT_DAYS) })}
          />
          <span>días</span>
        </div>
      )}
    </div>
  );
}
