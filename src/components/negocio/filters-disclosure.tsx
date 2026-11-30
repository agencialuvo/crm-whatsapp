"use client";

import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Módulo SALON — el botón «Filtros» y su bloque plegable, iguales en el Panel y en Clientes. Las fechas van
 * siempre a la vista (`RangePicker`); solo los filtros propios de cada pantalla se pliegan aquí. Plegar no
 * borra nada: el valor de cada filtro vive en la pantalla, no en el bloque.
 */
export function FiltersButton({
  open,
  onToggle,
  active,
  controls,
}: {
  open: boolean;
  onToggle: () => void;
  /** Hay algún filtro elegido: el botón lleva un punto. */
  active: boolean;
  /** `id` del bloque que abre (`aria-controls`). */
  controls: string;
}) {
  return (
    <Button variant="outline" size="sm" onClick={onToggle} aria-expanded={open} aria-controls={controls}>
      <SlidersHorizontal className="h-4 w-4" aria-hidden />
      Filtros
      {active && (
        <>
          <span className="h-2 w-2 rounded-full bg-brand" aria-hidden />
          <span className="sr-only">(hay filtros activos)</span>
        </>
      )}
    </Button>
  );
}

/**
 * El bloque plegable, con una transición de altura (grid 0fr → 1fr). Plegado es `inert`: sus controles no
 * se alcanzan con el teclado ni los lee el lector de pantalla. Los desplegables se pintan en el body, así que
 * el recorte no los afecta. `collapsedClassName` anula el hueco del `space-y-*` del contenedor cuando está
 * plegado (p. ej. `-mb-5` dentro de `space-y-5`).
 */
export function FiltersPanel({
  id,
  open,
  collapsedClassName,
  children,
}: {
  id: string;
  open: boolean;
  collapsedClassName: string;
  children: React.ReactNode;
}) {
  return (
    <div
      id={id}
      inert={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity,margin] duration-200 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100" : cn(collapsedClassName, "grid-rows-[0fr] opacity-0")
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="flex justify-start p-1">
          <div className="flex flex-wrap items-center justify-start gap-x-4 gap-y-2">{children}</div>
        </div>
      </div>
    </div>
  );
}
