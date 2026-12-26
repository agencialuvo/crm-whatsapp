"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { SearchInput } from "@/components/ui/search-input";
import { PAGE_CONTAINER } from "@/lib/page-container";
import { matchesQuery } from "@/lib/search";
import { cn } from "@/lib/utils";

export type CitasTab = "sillas" | "calendario" | "enlaces";

const TABS: { id: CitasTab; label: string }[] = [
  // «Por equipo» y no «Por barberos»: el sistema sirve a negocios de distintos rubros.
  { id: "sillas", label: "Por equipo" },
  { id: "calendario", label: "Calendario general" },
];

/** La búsqueda de Citas vive en la URL (`?q=`): la leen las dos vistas y sobrevive al cambiar de pestaña. */
export const CITAS_QUERY_PARAM = "q";

/** Lo que se escribió en el buscador de Citas (vacío = sin filtro). */
export function useCitasQuery(): string {
  return useSearchParams().get(CITAS_QUERY_PARAM) ?? "";
}

/** ¿La cita coincide con la búsqueda? Por cliente, servicio u oferta y nota (sin acentos ni mayúsculas). */
export function bookingMatches(
  query: string,
  b: { contact: { name: string } | null; itemName?: string | null; notes: string | null }
): boolean {
  return matchesQuery(query, { text: [b.contact?.name, b.itemName, b.notes] });
}

/**
 * Módulo SALON — la barra superior de Citas, con el patrón de Servicios: el selector agrupado de las dos
 * vistas (agenda por equipo y calendario general) y, a su lado, el buscador. Las pestañas son ENLACES
 * (`?pestana=`): recargar o compartir el enlace abre en el mismo sitio, y llevan la búsqueda consigo.
 */
export function CitasViewBar({ active, canManage = false }: { active: CitasTab; canManage?: boolean }) {
  const params = useSearchParams();
  const urlQuery = params.get(CITAS_QUERY_PARAM) ?? "";
  const [query, setQuery] = useState(urlQuery);

  // Escribir actualiza la URL tras una pausa breve, SIN pedir la página al servidor (`replaceState`, que
  // Next sincroniza con `useSearchParams`): las vistas filtran lo que ya tienen cargado.
  useEffect(() => {
    if (query.trim() === urlQuery.trim()) return;
    const t = setTimeout(() => {
      const next = new URLSearchParams(window.location.search);
      if (query.trim()) next.set(CITAS_QUERY_PARAM, query.trim());
      else next.delete(CITAS_QUERY_PARAM);
      const qs = next.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    }, 250);
    return () => clearTimeout(t);
  }, [query, urlQuery]);

  const q = urlQuery.trim();
  return (
    <div className={cn(PAGE_CONTAINER, "flex flex-wrap items-center gap-3")}>
      {/* El mismo selector agrupado de Servicios / Ofertas (`TabButton` de `catalog-client.tsx`). */}
      <nav aria-label="Vistas de Citas" className="flex max-w-full gap-1 overflow-x-auto rounded-md bg-secondary p-1">
        {TABS.filter((t) => t.id !== "enlaces" || canManage).map((t) => {
          const current = t.id === active;
          return (
            <Link
              key={t.id}
              href={t.id === "enlaces" ? "/citas/enlaces" : `/citas?pestana=${t.id}${q ? `&${CITAS_QUERY_PARAM}=${encodeURIComponent(q)}` : ""}`}
              aria-current={current ? "page" : undefined}
              className={cn(
                "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-3 py-1.5 text-[13.5px] font-semibold transition-colors",
                // `ring-inset`: el anillo de foco no se recorta con el desplazamiento horizontal del grupo.
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                current ? "bg-background text-foreground shadow-sm" : "text-text-2 hover:text-foreground"
              )}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>
      {/* Mismo buscador que «Buscar por nombre de servicio...» en Servicios. */}
      {active !== "enlaces" && (
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Buscar por cliente, servicio o nota..."
          ariaLabel="Buscar citas"
          className="min-w-[14rem] flex-1"
        />
      )}
    </div>
  );
}
