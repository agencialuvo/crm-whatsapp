"use client";

import { Search, X } from "lucide-react";
import { SearchSelect, type SearchSelectOption } from "@/components/ui/search-select";
import { cn } from "@/lib/utils";

/**
 * REGLA DEL SISTEMA (filtros): todo filtro con desplegable usa `FilterSelect` dentro de `FilterBar`, con el
 * estilo de la Tubería (Pipeline): cápsula de borde fino, misma altura que el buscador, chevron a la derecha y
 * texto truncado. Prohibido un `label` suelto + selector, un desplegable nativo o una variante propia por vista.
 * Guía: docs/guia-filtros.md.
 */

export type FilterOption = SearchSelectOption;

const CAPSULE =
  "h-9 rounded-lg border-border-strong bg-chip px-3.5 text-[13px] shadow-sm hover:bg-chip";
const ACTIVE = "border-brand bg-brand-soft";

/**
 * Un filtro desplegable. `value === defaultValue` (por defecto `""`) = sin filtrar; cualquier otro valor lo
 * resalta y muestra la «×» para limpiarlo. La lista siempre trae buscador (`searchable={false}` solo para
 * filtros de 2–3 opciones).
 */
export function FilterSelect({
  options,
  value,
  defaultValue = "",
  placeholder,
  labelPrefix,
  ariaLabel,
  searchPlaceholder,
  searchable = true,
  clearable = true,
  disabled,
  loading,
  onChange,
  className = "w-44",
  minListWidth = 200,
}: {
  options: readonly FilterOption[];
  value: string;
  /** Valor de «sin filtrar». */
  defaultValue?: string;
  /** Texto corto cuando no se filtra: «Todos», «Todo canal»… */
  placeholder: string;
  /** Etiqueta compacta dentro de la cápsula, antes del valor: «Profesional», «Canal». */
  labelPrefix?: string;
  /** Nombre accesible (obligatorio: no hay `label` visible aparte). */
  ariaLabel: string;
  searchPlaceholder?: string;
  searchable?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  loading?: boolean;
  onChange: (value: string) => void;
  className?: string;
  minListWidth?: number;
}) {
  const active = value !== defaultValue;
  const shown = options.find((o) => o.value === value)?.label;
  const title = active && shown ? (labelPrefix ? `${labelPrefix}: ${shown}` : shown) : ariaLabel;
  return (
    <div className={cn("relative", className)} title={title} aria-busy={loading || undefined}>
      <SearchSelect
        value={value}
        onChange={onChange}
        // El «sin filtrar» siempre es la primera opción (así también se limpia desde la lista).
        options={
          (defaultValue === ""
            ? options.filter((o) => o.value !== "")
            : [{ value: defaultValue, label: placeholder }, ...options.filter((o) => o.value !== defaultValue)]) as SearchSelectOption[]
        }
        emptyLabel={defaultValue === "" ? placeholder : undefined}
        emptyShowsPlaceholder
        placeholder={loading ? "Cargando…" : placeholder}
        prefix={labelPrefix ? `${labelPrefix}:` : undefined}
        ariaLabel={ariaLabel}
        searchPlaceholder={searchPlaceholder ?? "Buscar…"}
        hideSearch={!searchable}
        disabled={disabled || loading}
        minListWidth={minListWidth}
        triggerClassName={cn(CAPSULE, active && ACTIVE, active && clearable && "pr-11")}
      />
      {active && clearable && !disabled && !loading && (
        <button
          type="button"
          aria-label={`Quitar filtro: ${ariaLabel}`}
          onClick={() => onChange(defaultValue)}
          className="absolute right-8 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-text-3 hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft"
        >
          <X className="h-3 w-3" aria-hidden />
        </button>
      )}
    </div>
  );
}

/** El buscador de la barra (misma cápsula y altura que `FilterSelect`). Va PRIMERO. Se controla desde fuera con `key`. */
export function FilterSearch({
  placeholder,
  ariaLabel,
  value,
  defaultValue = "",
  onChange,
  className,
}: {
  placeholder: string;
  ariaLabel: string;
  /** Con `value` es controlado; sin él, no controlado (el padre aplica el debounce y no se pierde el foco). */
  value?: string;
  defaultValue?: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-9 min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-border-strong bg-chip px-3.5 shadow-sm focus-within:border-brand focus-within:ring-[3px] focus-within:ring-brand-soft sm:max-w-sm",
        className
      )}
    >
      <Search className="h-4 w-4 shrink-0 text-text-3" strokeWidth={1.7} aria-hidden />
      <input
        placeholder={placeholder}
        aria-label={ariaLabel}
        {...(value !== undefined ? { value } : { defaultValue })}
        onChange={(e) => onChange(e.target.value)}
        className="w-full bg-transparent text-[13px] outline-none placeholder:text-text-3"
      />
    </div>
  );
}

/** La barra: buscador y filtros en línea con separación uniforme, y «Limpiar filtros» cuando hay alguno activo. */
export function FilterBar({
  children,
  activeCount = 0,
  onClear,
  className,
  testId,
  actions,
}: {
  children: React.ReactNode;
  /** Botones propios de la pantalla: van al extremo derecho de la barra. */
  actions?: React.ReactNode;
  /** Cuántos filtros están activos (el buscador cuenta si tiene texto). */
  activeCount?: number;
  onClear?: () => void;
  className?: string;
  testId?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)} data-testid={testId}>
      {children}
      {onClear && activeCount > 0 && (
        <button
          type="button"
          onClick={onClear}
          data-testid="filters-clear"
          className="inline-flex h-9 items-center gap-1 rounded-lg px-3 text-[13px] font-semibold text-text-2 hover:bg-chip hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
          Limpiar filtros
        </button>
      )}
      {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
    </div>
  );
}
