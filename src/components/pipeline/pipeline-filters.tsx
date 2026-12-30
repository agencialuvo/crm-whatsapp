"use client";

import { useEffect, useState } from "react";
import { CHANNEL_LABEL, type Channel } from "@/lib/channels";
import type { BoardFiltersDto, PriorityValue } from "@/lib/types";
import { FilterBar, FilterSearch, FilterSelect } from "@/components/ui/filter-select";

/**
 * 044 — Barra de filtros del tablero. La búsqueda es la de la Bandeja (nombre, teléfono o texto de un
 * mensaje) y es un input NO controlado: el padre aplica el debounce y la lista se actualiza sin que el
 * operador pierda el foco ni lo que lleva escrito.
 */
export function PipelineFilters({
  filters,
  channels,
  onChange,
  onClear,
  actions,
}: {
  /** Lo que va al extremo derecho de la barra (p. ej. «Gestionar etapas»). */
  actions?: React.ReactNode;
  filters: BoardFiltersDto;
  channels: readonly Channel[];
  onChange: (patch: Partial<BoardFiltersDto>) => void;
  /** Limpia TODO (incluido el texto del buscador). */
  onClear: () => void;
}) {
  // El buscador no es controlado (no pierde el foco): al limpiar se vuelve a montar vacío.
  const [searchKey, setSearchKey] = useState(0);
  const activeCount = [filters.q?.trim(), filters.priority, filters.tag, filters.service, filters.channel].filter(Boolean).length;
  const [tags, setTags] = useState<{ id: string; name: string }[]>([]);
  const [services, setServices] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    let vivo = true;
    void fetch("/api/tags")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { tags?: { id: string; name: string }[] } | null) => {
        if (vivo && d?.tags) setTags(d.tags);
      })
      .catch(() => null);
    return () => {
      vivo = false;
    };
  }, []);

  useEffect(() => {
    let vivo = true;
    void fetch("/api/pipeline/service-options")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { options?: { id: string; name: string }[] } | null) => {
        if (vivo && d?.options) setServices(d.options);
      })
      .catch(() => null);
    return () => {
      vivo = false;
    };
  }, []);

  return (
    <FilterBar
      className="border-b px-4 py-2 sm:px-6"
      testId="pipeline-filters"
      actions={actions}
      activeCount={activeCount}
      onClear={() => {
        setSearchKey((k) => k + 1);
        onClear();
      }}
    >
      <FilterSearch
        key={searchKey}
        placeholder="Buscar nombre, teléfono o mensaje…"
        ariaLabel="Buscar en el tablero"
        onChange={(q) => onChange({ q })}
      />

      <FilterSelect
        value={filters.priority ?? ""}
        onChange={(v) => onChange({ priority: (v || undefined) as PriorityValue | "sin" | undefined })}
        ariaLabel="Filtrar por prioridad"
        labelPrefix="Prioridad"
        placeholder="Todas"
        searchPlaceholder="Buscar prioridad…"
        options={[
          { value: "alta", label: "Alta" },
          { value: "media", label: "Media" },
          { value: "baja", label: "Baja" },
          { value: "sin", label: "Sin prioridad" },
        ]}
        className="w-40"
      />

      {tags.length > 0 && (
        <FilterSelect
          value={filters.tag ?? ""}
          onChange={(v) => onChange({ tag: v || undefined })}
          ariaLabel="Filtrar por etiqueta"
          labelPrefix="Etiqueta"
          placeholder="Todas"
          searchPlaceholder="Buscar etiqueta…"
          options={tags.map((t) => ({ value: t.id, label: t.name }))}
        />
      )}

      {services.length > 0 && (
        <FilterSelect
          value={filters.service ?? ""}
          onChange={(v) => onChange({ service: v || undefined })}
          ariaLabel="Filtrar por servicio"
          labelPrefix="Servicio"
          placeholder="Todos"
          searchPlaceholder="Buscar servicio…"
          options={services.map((x) => ({ value: x.id, label: x.name }))}
          className="w-48"
        />
      )}

      {channels.length > 1 && (
        <FilterSelect
          value={filters.channel ?? ""}
          onChange={(v) => onChange({ channel: (v || undefined) as Channel | undefined })}
          ariaLabel="Filtrar por canal"
          labelPrefix="Canal"
          placeholder="Todos"
          searchPlaceholder="Buscar canal…"
          options={channels.map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))}
          className="w-40"
        />
      )}
    </FilterBar>
  );
}
