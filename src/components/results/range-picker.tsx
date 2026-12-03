"use client";

import { DatePicker } from "@/components/ui/date-picker";
import { addDaysISO } from "@/lib/time/slots";
import { cn } from "@/lib/utils";

export type Range = { from: string; to: string };

/**
 * 019 — Selector de rango. Los atajos cubren casi todas las consultas reales;
 * las fechas sueltas están para la excepción. Todo se interpreta en la zona
 * del negocio del lado del servidor: aquí solo viajan fechas de calendario.
 */
export function RangePicker({
  value,
  onChange,
  today,
  presets,
  all,
}: {
  value: Range;
  onChange: (r: Range) => void;
  /** `YYYY-MM-DD` de hoy en la zona del negocio. */
  today: string;
  /** Atajos propios (el cierre de caja necesita «Hoy» y «Ayer»); por defecto, los de Resultados. */
  presets?: { label: string; range: Range }[];
  /**
   * Opcional: un atajo «Todos» (sin fechas) antes de los demás. Mientras está activo ningún otro atajo se marca;
   * elegir un atajo o una fecha llama a `onChange` y quien lo usa lo apaga.
   */
  all?: { active: boolean; onSelect: () => void };
}) {
  const atajos = presets ?? shortcuts(today);
  const activo = all?.active
    ? undefined
    : atajos.find((a) => a.range.from === value.from && a.range.to === value.to);
  const chip = (pressed: boolean) =>
    cn(
      "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      pressed ? "border-brand bg-brand-tint text-brand-text" : "text-text-2 hover:bg-accent hover:text-foreground"
    );

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Periodo">
        {all && (
          <button type="button" aria-pressed={all.active} onClick={all.onSelect} className={chip(all.active)}>
            Todos
          </button>
        )}
        {atajos.map((a) => (
          <button
            key={a.label}
            type="button"
            aria-pressed={activo?.label === a.label}
            onClick={() => onChange(a.range)}
            className={chip(activo?.label === a.label)}
          >
            {a.label}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1.5 text-xs text-text-3">
        <DatePicker
          compact
          value={value.from}
          max={value.to}
          onChange={(day) => onChange({ ...value, from: day })}
          ariaLabel="Desde"
          className="w-32"
        />
        <span aria-hidden>a</span>
        <DatePicker
          compact
          value={value.to}
          min={value.from}
          onChange={(day) => onChange({ ...value, to: day })}
          ariaLabel="Hasta"
          className="w-32"
        />
      </div>
    </div>
  );
}

/**
 * Los atajos se calculan sobre el "hoy" del NEGOCIO, que llega resuelto del
 * servidor: con la fecha del navegador, un dueño revisando de noche desde
 * otra zona pediría un rango que no es el suyo, y el servidor y el cliente
 * pintarían atajos distintos en el primer render.
 */
export function shortcuts(hoy: string): { label: string; range: Range }[] {
  const menos = (n: number) => addDaysISO(hoy, -n);
  const primeroDeMes = `${hoy.slice(0, 8)}01`;
  const finMesPasado = addDaysISO(primeroDeMes, -1);
  const iniMesPasado = `${finMesPasado.slice(0, 8)}01`;

  return [
    { label: "7 días", range: { from: menos(6), to: hoy } },
    { label: "30 días", range: { from: menos(29), to: hoy } },
    { label: "Este mes", range: { from: primeroDeMes, to: hoy } },
    { label: "Mes pasado", range: { from: iniMesPasado, to: finMesPasado } },
    { label: "90 días", range: { from: menos(89), to: hoy } },
  ];
}

/** El rango por defecto: últimos 30 días. */
export function defaultRange(hoy: string): Range {
  return shortcuts(hoy)[1]!.range;
}
