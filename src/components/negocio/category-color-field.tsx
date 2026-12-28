"use client";

import { useId } from "react";
import { Check } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  CATEGORY_COLOR_PRESETS,
  categoryBlockStyle,
  categoryTheme,
  normalizeHex,
  type CategoryColorMode,
} from "@/lib/category-color";
import { cn } from "@/lib/utils";

export type CategoryColorValue = { hex: string | null; mode: CategoryColorMode };

const MODES: { value: CategoryColorMode; label: string; hint: string }[] = [
  { value: "soft", label: "Suave", hint: "Fondo tenue con barra de color" },
  { value: "solid", label: "Sólido", hint: "Color lleno con texto legible" },
  { value: "auto", label: "Automático", hint: "Sólido si es oscuro, suave si es claro" },
];

/**
 * Color de una categoría de servicio en la agenda: presets curados, selector libre (cualquier `#RRGGBB`),
 * modo de pintura y vista previa en vivo de cómo se verá en «Por equipo», en el mes y como etiqueta.
 * Sin color elegido se ve el gris neutro del sistema.
 */
export function CategoryColorField({
  category,
  value,
  onChange,
  disabled,
}: {
  /** El nombre de la categoría (para la vista previa); vacío = aún sin categoría. */
  category: string;
  value: CategoryColorValue;
  onChange: (next: CategoryColorValue) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const theme = categoryTheme(value.hex, value.mode);
  const label = category.trim() || "Categoría";
  const current = normalizeHex(value.hex);

  return (
    <div className="space-y-3 rounded-md border bg-subtle/40 p-3" aria-disabled={disabled || undefined}>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Colores sugeridos">
        {CATEGORY_COLOR_PRESETS.map((hex) => {
          const selected = current === hex;
          return (
            <button
              key={hex}
              type="button"
              disabled={disabled}
              onClick={() => onChange({ ...value, hex })}
              aria-label={`Color ${hex}`}
              aria-pressed={selected}
              className={cn(
                "flex h-7 w-7 items-center justify-center rounded-full border transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected ? "ring-2 ring-foreground ring-offset-2 ring-offset-background" : "hover:shadow-md",
                disabled && "opacity-50"
              )}
              style={{ backgroundColor: hex, borderColor: "rgba(0,0,0,0.15)" }}
            >
              {selected && <Check className="h-3.5 w-3.5" style={{ color: categoryTheme(hex).textOnSolid }} aria-hidden />}
            </button>
          );
        })}
        <label
          className={cn(
            "flex h-7 cursor-pointer items-center gap-1.5 rounded-full border bg-card px-2 text-xs text-text-2 hover:bg-accent",
            disabled && "pointer-events-none opacity-50"
          )}
        >
          <input
            type="color"
            aria-label="Elegir otro color"
            value={current ?? "#475569"}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, hex: e.target.value.toUpperCase() })}
            className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
          />
          Otro
        </label>
        <button
          type="button"
          disabled={disabled || value.hex === null}
          onClick={() => onChange({ ...value, hex: null })}
          className="rounded-full px-2 py-1 text-xs text-text-3 hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          Sin color
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={`${id}-hex`} className="text-xs text-text-3">
          Código
        </label>
        <Input
          id={`${id}-hex`}
          className="h-8 w-28 font-mono text-xs uppercase"
          placeholder="#475569"
          maxLength={7}
          disabled={disabled}
          value={value.hex ?? ""}
          onChange={(e) => {
            const raw = e.target.value.trim();
            // Se escribe libremente; solo un HEX completo y válido pasa a ser el color.
            if (raw === "") return onChange({ ...value, hex: null });
            const ok = normalizeHex(raw.startsWith("#") ? raw : `#${raw}`);
            onChange({ ...value, hex: ok && raw.replace("#", "").length >= 3 ? ok : raw });
          }}
          aria-invalid={value.hex !== null && current === null ? true : undefined}
        />
        <div className="flex gap-1" role="group" aria-label="Cómo se pinta">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              title={m.hint}
              disabled={disabled}
              aria-pressed={value.mode === m.value}
              onClick={() => onChange({ ...value, mode: m.value })}
              className={cn(
                "rounded-md border px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                value.mode === m.value ? "border-brand bg-brand-tint text-brand-text" : "text-text-2 hover:bg-accent"
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      {value.hex !== null && current === null && (
        <p role="alert" className="text-xs text-danger-text">
          Escribe un color válido, por ejemplo #1D4ED8.
        </p>
      )}

      <div className="space-y-2" aria-label="Vista previa">
        <p className="text-[11px] font-medium uppercase tracking-wide text-text-3">Vista previa</p>
        <div className="grid gap-2 sm:grid-cols-[1.4fr_1fr]">
          {/* (a) Bloque de cita en «Por equipo». */}
          <div
            className="rounded-sm border px-2 py-1 text-xs leading-tight"
            style={categoryBlockStyle(theme)}
            data-testid="category-preview-block"
          >
            <span className="block truncate font-semibold">Ana Torres</span>
            <span className="block truncate text-[11px]">{label}</span>
            <span className="block truncate text-[11px] opacity-80">10:00 a. m.–10:45 a. m. · 45 min</span>
          </div>
          <div className="space-y-2">
            {/* (b) Ítem del calendario mensual. */}
            <div className="flex min-w-0 items-center gap-1.5 rounded-[5px] border bg-card px-1.5 py-1 text-[11.5px]">
              <span
                aria-hidden
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: theme.borderAccent, boxShadow: "0 0 0 1.5px #FFFFFF" }}
              />
              <span className="font-mono text-[10.5px] text-text-3">10:00 a. m.</span>
              <span className="truncate">Ana Torres</span>
            </div>
            {/* (c) Etiqueta de la categoría. */}
            <span
              className="inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-[11px] font-medium"
              style={{ backgroundColor: theme.bgSoft, color: theme.textOnSoft, borderColor: theme.borderSoft }}
            >
              <span className="truncate">{label}</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
