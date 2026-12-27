"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, CalendarClock, Search, X, ExternalLink, FileText, LayoutTemplate, Link2, Pause, Pencil, Play, Plus, Store, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { apiFetch, describeError } from "@/components/negocio/api";
import { CopyLink, EventEditor, type Refs } from "@/components/citas/event-types-client";
import { EventWizard } from "@/components/recursos/event-wizard";
import type { BusinessPageRefs, BusinessPageView } from "@/server/business-page/page";
import { MODALITY_LABEL, PRICING_LABEL, minutesLabel, publicEventPath, type EventTypeView } from "@/lib/event-types";
import { hoursSummary } from "@/lib/event-hours";
import {
  ARTIFACT_KINDS,
  ARTIFACT_STATUS_FILTERS,
  ARTIFACT_TYPE_FILTERS,
  matchesArtifactFilters,
  type ArtifactStatusFilter,
  type ArtifactTypeFilter,
} from "@/lib/artifacts";
import { money } from "@/lib/salon/format";
import { cn } from "@/lib/utils";

/** Lo que está abierto en el panel de la derecha: un evento existente (por id), uno nuevo, o nada. */
type Selection = { kind: "event"; id: string } | { kind: "new-event" } | null;

/** La Página de negocio es una pantalla propia (con pestañas); el listado solo lleva hasta ella. */
const PAGE_HREF = "/recursos/pagina-negocio";

/** La selección vive en la URL (`?evento=<id>` o `?nuevo=evento`) para que recargar o compartir el enlace abra en el mismo sitio. */
function writeUrl(sel: Selection) {
  const next = new URLSearchParams(window.location.search);
  next.delete("evento");
  next.delete("nuevo");
  next.delete("pagina");
  if (sel?.kind === "event") next.set("evento", sel.id);
  if (sel?.kind === "new-event") next.set("nuevo", "evento");
  const qs = next.toString();
  window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
}

/** El enlace sin «https://», para mostrarlo compacto (el completo va en el `title` y es lo que se copia). */
const shortLink = (url: string) => url.replace(/^https?:\/\//, "");

/** Paso de confirmación en línea antes de borrar: nada se borra con un solo clic. */
export function ConfirmBar({ question, busy, onConfirm, onCancel }: { question: string; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div role="alertdialog" aria-label="Confirmar borrado" className="flex flex-wrap items-center gap-2 rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
      <span className="min-w-0 flex-1">{question}</span>
      <Button size="sm" variant="destructive" disabled={busy} onClick={onConfirm}>
        {busy ? "Borrando…" : "Sí, borrar"}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
        Cancelar
      </Button>
    </div>
  );
}

/** Enlace público compacto: una sola línea con puntos suspensivos, así un enlace largo nunca deforma la tarjeta. */
function LinkChip({ url }: { url: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 rounded-md bg-subtle px-2 py-1 text-[11.5px] text-text-2" title={url}>
      <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate font-mono">{shortLink(url)}</span>
    </span>
  );
}

const openLinkClass =
  "inline-flex h-8 items-center gap-1.5 rounded-full border border-border-strong px-3 text-xs font-semibold hover:border-foreground";

/** El menú «Crear»: lo que ya existe (Evento, Página de negocio) y lo que viene, a la vista pero apagado. Lo usan el botón de arriba y el del estado vacío. */
function CreateMenu({
  onCreateEvent,
  onOpenPage,
  withIcon = true,
  align = "right",
}: {
  onCreateEvent: () => void;
  onOpenPage: () => void;
  withIcon?: boolean;
  align?: "right" | "center";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className={cn("relative", align === "center" && "inline-block")}>
      <Button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {withIcon && <Plus className="h-4 w-4" aria-hidden />} Crear recurso
      </Button>
      {open && (
        <div role="menu" aria-label="Qué quieres crear" className={cn(
            "absolute z-20 mt-2 w-72 rounded-lg border bg-background p-1 text-left shadow-lg",
            align === "center" ? "left-1/2 -translate-x-1/2" : "right-0"
          )}>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => {
              setOpen(false);
              onCreateEvent();
            }}
          >
            <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>
              <span className="block text-sm font-semibold">{ARTIFACT_KINDS.event.label} con calendario</span>
              <span className="block text-xs text-text-3">{ARTIFACT_KINDS.event.hint}</span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => {
              setOpen(false);
              onOpenPage();
            }}
          >
            <Store className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>
              <span className="block text-sm font-semibold">{ARTIFACT_KINDS.page.label}</span>
              <span className="block text-xs text-text-3">{ARTIFACT_KINDS.page.hint}</span>
            </span>
          </button>
          {(["form", "landing"] as const).map((k) => (
            <div key={k} role="menuitem" aria-disabled="true" className="flex cursor-not-allowed items-start gap-3 rounded-md px-3 py-2.5 opacity-60">
              {k === "form" ? <FileText className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <LayoutTemplate className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-sm font-semibold">
                  {ARTIFACT_KINDS[k].label} <Badge variant="secondary">Próximamente</Badge>
                </span>
                <span className="block text-xs text-text-3">{ARTIFACT_KINDS[k].hint}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ArtifactsClient({
  orgSlug,
  currency,
  hostName,
  initialEventId,
  startNew,
}: {
  orgSlug: string;
  currency: string;
  /** Quien inició sesión: es el «Host» por defecto de un evento nuevo cuando no hay equipo. */
  hostName: string;
  initialEventId: string | null;
  startNew: boolean;
}) {
  const [items, setItems] = useState<EventTypeView[] | null>(null);
  const [refs, setRefs] = useState<Refs>({ staff: [], services: [] });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<ArtifactTypeFilter>("all");
  const [statusFilter, setStatusFilter] = useState<ArtifactStatusFilter>("all");
  // Borrado en dos pasos: qué se está por borrar (id del evento o «page») y desde dónde se pidió (tarjeta o panel).
  const [confirm, setConfirm] = useState<{ key: string; from: "card" | "panel" } | null>(null);
  const [listNotice, setListNotice] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<Selection>(
    startNew ? { kind: "new-event" } : initialEventId ? { kind: "event", id: initialEventId } : null
  );
  // La Página de negocio (una por negocio): su configuración y lo que se puede elegir para mostrar.
  const [bizPage, setBizPage] = useState<{ page: BusinessPageView; refs: BusinessPageRefs } | null>(null);
  // Cambia al guardar: el formulario se vuelve a montar con lo guardado y deja de verse «con cambios».
  const [version, setVersion] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  const dirtyRef = useRef(false);

  useEffect(() => setOrigin(window.location.origin), []);

  const load = useCallback(async () => {
    try {
      const data = await apiFetch<{ eventTypes: EventTypeView[] } & Refs>("/api/event-types");
      setItems(data.eventTypes);
      setRefs({ staff: data.staff, services: data.services, profile: data.profile, slotMinutes: data.slotMinutes });
      setError(null);
      return data.eventTypes;
    } catch (err) {
      setError(describeError(err));
      return null;
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const loadPage = useCallback(async () => {
    try {
      setBizPage(await apiFetch<{ page: BusinessPageView; refs: BusinessPageRefs }>("/api/business-page"));
    } catch (err) {
      setError(describeError(err));
    }
  }, []);
  useEffect(() => {
    void loadPage();
  }, [loadPage]);

  const onDirtyChange = useCallback((d: boolean) => {
    dirtyRef.current = d;
    setDirty(d);
  }, []);

  // Cerrar la pestaña o recargar con cambios sin guardar: el navegador avisa.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  /** Cambiar de lo abierto pregunta antes si hay cambios sin guardar. */
  function select(next: Selection) {
    if (dirtyRef.current && !window.confirm("Tienes cambios sin guardar. ¿Descartarlos?")) return;
    dirtyRef.current = false;
    setDirty(false);
    setNotice(null);
    setConfirm(null);
    setSelection(next);
    writeUrl(next);
  }

  /** Abre la pantalla de la Página de negocio (con la misma pregunta si hay cambios sin guardar en el panel). */
  function openPage() {
    if (dirtyRef.current && !window.confirm("Tienes cambios sin guardar. ¿Descartarlos?")) return;
    dirtyRef.current = false;
    setDirty(false);
    window.location.assign(PAGE_HREF);
  }

  // Escape cierra el panel (con la misma pregunta si hay cambios sin guardar).
  const selectRef = useRef(select);
  selectRef.current = select;
  const open = selection !== null;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") selectRef.current(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const events = useMemo(() => items ?? [], [items]);
  const selectedEvent = selection?.kind === "event" ? (events.find((e) => e.id === selection.id) ?? null) : null;
  // Un `?evento=` que ya no existe (borrado o de otro negocio) no deja el panel vacío y roto.
  const missing = selection?.kind === "event" && items !== null && !selectedEvent;

  async function toggle(e: EventTypeView) {
    const pausing = e.status === "active";
    setBusyId(e.id);
    setListNotice(null);
    try {
      await apiFetch(`/api/event-types/${e.id}`, { method: "PATCH", json: { status: pausing ? "paused" : "active" } });
      await load();
      // El estado también vive dentro del formulario abierto: se vuelve a montar con el dato nuevo si no hay cambios.
      if (selection?.kind === "event" && selection.id === e.id && !dirtyRef.current) setVersion((v) => v + 1);
      setListNotice(pausing ? `«${e.name}» quedó en pausa: su enlace no recibe reservas.` : `«${e.name}» está activo otra vez.`);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyId(null);
    }
  }

  async function togglePage() {
    if (!bizPage?.page.exists) return;
    const pausing = bizPage.page.status === "active";
    setBusyId("page");
    setListNotice(null);
    try {
      await apiFetch("/api/business-page", { method: "PUT", json: { status: pausing ? "paused" : "active" } });
      await loadPage();
      setListNotice(pausing ? "La Página de negocio quedó en pausa: su enlace dejó de mostrarse." : "La Página de negocio está activa otra vez.");
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyId(null);
    }
  }

  /** Borra lo que se confirmó (un evento o la Página de negocio), actualiza el listado y limpia la URL si estaba abierto. */
  async function removeConfirmed() {
    if (!confirm) return;
    const key = confirm.key;
    const isPage = key === "page";
    const ev = isPage ? null : events.find((e) => e.id === key);
    if (!isPage && !ev) return setConfirm(null);
    setBusyId(key);
    setListNotice(null);
    try {
      await apiFetch(isPage ? "/api/business-page" : `/api/event-types/${key}`, { method: "DELETE" });
      dirtyRef.current = false;
      setDirty(false);
      setConfirm(null);
      if (!isPage && selection?.kind === "event" && selection.id === key) {
        setSelection(null);
        writeUrl(null);
      }
      if (isPage) await loadPage();
      else await load();
      setListNotice(isPage ? "Página de negocio borrada." : `«${ev!.name}» borrado.`);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyId(null);
    }
  }

  async function onSaved(saved: EventTypeView) {
    const creating = selection?.kind === "new-event";
    await load();
    dirtyRef.current = false;
    setDirty(false);
    setVersion((v) => v + 1);
    if (creating) {
      // Un evento NUEVO no abre otra pantalla: el panel se cierra y la tarjeta ya está en el listado.
      setSelection(null);
      writeUrl(null);
      setListNotice(`«${saved.name}» creado. Ya aparece en tu lista y puedes compartir su enlace.`);
      return;
    }
    const next: Selection = { kind: "event", id: saved.id };
    setSelection(next);
    writeUrl(next);
    setNotice("Cambios guardados.");
  }

  const panelOpen = selection !== null;
  const q = query.trim().toLowerCase();
  const pageStatus = bizPage?.page.status ?? "paused";
  // La Página de negocio solo se muestra cuando ya existe; para crearla se usa «Crear».
  const showPageCard =
    bizPage !== null &&
    bizPage.page.exists &&
    matchesArtifactFilters("page", pageStatus, typeFilter, statusFilter) &&
    (!q || `página de negocio ${bizPage.page.path}`.toLowerCase().includes(q));
  const visibleEvents = useMemo(
    () =>
      events.filter(
        (e) =>
          matchesArtifactFilters("event", e.status, typeFilter, statusFilter) &&
          (!q || `${e.name} ${e.slug} ${e.serviceName ?? ""} ${publicEventPath(orgSlug, e.slug)}`.toLowerCase().includes(q))
      ),
    [events, typeFilter, statusFilter, q, orgSlug]
  );
  // Conteos limpios: cada chip cuenta con el OTRO filtro aplicado (la página de negocio solo cuenta si ya existe).
  const pageExists = !!bizPage?.page.exists;
  const typeCounts = useMemo(() => {
    const c = (t: ArtifactTypeFilter) =>
      events.filter((e) => matchesArtifactFilters("event", e.status, t, statusFilter)).length +
      (pageExists && matchesArtifactFilters("page", pageStatus, t, statusFilter) ? 1 : 0);
    return Object.fromEntries(ARTIFACT_TYPE_FILTERS.map((f) => [f.id, f.soon ? 0 : c(f.id)])) as Record<ArtifactTypeFilter, number>;
  }, [events, pageExists, pageStatus, statusFilter]);
  const statusCounts = useMemo(() => {
    const c = (st: ArtifactStatusFilter) =>
      events.filter((e) => matchesArtifactFilters("event", e.status, typeFilter, st)).length +
      (pageExists && matchesArtifactFilters("page", pageStatus, typeFilter, st) ? 1 : 0);
    return Object.fromEntries(ARTIFACT_STATUS_FILTERS.map((f) => [f.id, c(f.id)])) as Record<ArtifactStatusFilter, number>;
  }, [events, pageExists, pageStatus, typeFilter]);
  const nothingToShow = !showPageCard && visibleEvents.length === 0;
  const hasAnything = events.length > 0 || pageExists;
  const filtersActive = typeFilter !== "all" || statusFilter !== "all" || q !== "";

  return (
    <div className="mx-auto w-full max-w-7xl space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-xl">
          <h3 className="text-base font-bold">Recursos</h3>
          <p className="mt-1 text-sm text-text-3">
            Calendarios de reserva y páginas que compartes con tus clientes. Elige uno para editarlo o crea uno nuevo.
          </p>
        </div>
        <CreateMenu onCreateEvent={() => select({ kind: "new-event" })} onOpenPage={openPage} />
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
          {error}
        </p>
      )}

      <div className="min-w-0">
        {/* Listado. En pantallas angostas, con algo abierto, el panel ocupa su lugar (con «Volver al listado»). */}
        <section aria-label="Listado de recursos" className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b pb-2">
            <div className="flex items-center gap-2">
              <label htmlFor="art-type" className="text-sm font-medium text-text-2">
                Categoría:
              </label>
              <SearchSelect
                id="art-type"
                value={typeFilter}
                onChange={(v) => setTypeFilter(v as ArtifactTypeFilter)}
                options={ARTIFACT_TYPE_FILTERS.filter((f) => !f.soon).map((f) => ({
                  value: f.id,
                  label: `${f.id === "all" ? "Todas" : f.label} (${typeCounts[f.id]})`,
                }))}
                searchPlaceholder="Buscar categoría…"
                className="w-48"
              />
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="art-status" className="text-sm font-medium text-text-2">
                Estado:
              </label>
              <SearchSelect
                id="art-status"
                value={statusFilter}
                onChange={(v) => setStatusFilter(v as ArtifactStatusFilter)}
                options={ARTIFACT_STATUS_FILTERS.map((f) => ({
                  value: f.id,
                  label: `${f.label} (${statusCounts[f.id]})`,
                }))}
                searchPlaceholder="Buscar estado…"
                className="w-44"
              />
            </div>
            <div className="relative ml-auto w-full sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-3" aria-hidden />
              <Input
                type="search"
                aria-label="Buscar recursos por nombre o enlace"
                placeholder="Buscar por nombre o enlace"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="pl-8"
              />
            </div>
          </div>

          {listNotice && (
            <p role="status" className="rounded-md border border-success-soft bg-success-tint px-3 py-2 text-sm text-success-text">
              {listNotice}
            </p>
          )}

          {items === null && !error && <p className="text-sm text-text-3">Cargando…</p>}

          {items !== null && bizPage !== null && !hasAnything && (
            <div className="rounded-lg border border-dashed p-8 text-center">
              <LayoutTemplate className="mx-auto h-8 w-8 text-text-3" aria-hidden />
              <p className="mt-2 font-semibold">Aún no tienes recursos</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-text-3">
                Empieza creando lo que necesites: un evento, una página de negocio, un formulario o una landing page.
              </p>
              <div className="mt-4">
                <CreateMenu align="center" onCreateEvent={() => select({ kind: "new-event" })} onOpenPage={openPage} />
              </div>
            </div>
          )}

          {items !== null && hasAnything && nothingToShow && (
            <div className="rounded-lg border border-dashed p-6 text-center text-sm text-text-3">
              Ningún recurso coincide con estos filtros.
              {filtersActive && (
                <div className="mt-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setTypeFilter("all");
                      setStatusFilter("all");
                      setQuery("");
                    }}
                  >
                    Quitar filtros
                  </Button>
                </div>
              )}
            </div>
          )}

          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {showPageCard && bizPage && (
              <li className="rounded-xl border bg-card p-3.5 transition-colors">
                <button
                  type="button"
                  onClick={openPage}
                  className="flex w-full min-w-0 items-start gap-3 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-text-2">
                    <Store className="h-[18px] w-[18px]" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[10.5px] font-semibold uppercase tracking-wide text-text-3">{ARTIFACT_KINDS.page.label}</span>
                    <span className="mt-0.5 flex min-w-0 items-center gap-2">
                      <span className="truncate font-semibold">Mi página</span>
                      <Badge variant={pageStatus === "active" ? "default" : "secondary"}>
                        {pageStatus === "active" ? "Activa" : "En pausa"}
                      </Badge>
                    </span>
                    <span className="mt-1 block text-xs text-text-3">
                      {`${bizPage.page.itemIds.length} ${bizPage.page.itemIds.length === 1 ? "evento" : "eventos"} · ${bizPage.page.cover.length} ${bizPage.page.cover.length === 1 ? "imagen" : "imágenes"}`}
                    </span>
                  </span>
                </button>
                {bizPage.page.exists && (
                  <div className="mt-2.5">
                    <LinkChip url={`${origin}${bizPage.page.path}`} />
                  </div>
                )}
                {confirm?.key === "page" && confirm.from === "card" ? (
                  <div className="mt-2.5">
                    <ConfirmBar
                      question="¿Borrar la Página de negocio? Su enlace dejará de funcionar."
                      busy={busyId === "page"}
                      onConfirm={() => void removeConfirmed()}
                      onCancel={() => setConfirm(null)}
                    />
                  </div>
                ) : (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {bizPage.page.exists && <CopyLink url={`${origin}${bizPage.page.path}`} />}
                    {bizPage.page.exists && (
                      <a href={bizPage.page.path} target="_blank" rel="noopener noreferrer" className={openLinkClass}>
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden /> Abrir
                      </a>
                    )}
                    {bizPage.page.exists && (
                      <Button size="sm" variant="outline" disabled={busyId === "page"} onClick={() => void togglePage()}>
                        {pageStatus === "active" ? <Pause className="h-3.5 w-3.5" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
                        {pageStatus === "active" ? "Pausar" : "Activar"}
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={openPage}>
                      <Pencil className="h-3.5 w-3.5" aria-hidden /> Editar
                    </Button>
                    {bizPage.page.exists && (
                      <Button size="sm" variant="outline" onClick={() => setConfirm({ key: "page", from: "card" })}>
                        <Trash2 className="h-3.5 w-3.5" aria-hidden /> Borrar
                      </Button>
                    )}
                  </div>
                )}
              </li>
            )}
            {visibleEvents.map((e) => {
              const path = publicEventPath(orgSlug, e.slug);
              const url = `${origin}${path}`;
              const current = selection?.kind === "event" && selection.id === e.id;
              return (
                <li key={e.id} className={cn("rounded-xl border bg-card p-3.5 transition-colors", current && "border-foreground bg-secondary/40")}>
                  <button
                    type="button"
                    aria-current={current ? "true" : undefined}
                    onClick={() => select({ kind: "event", id: e.id })}
                    className="flex w-full min-w-0 items-start gap-3 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: `${e.color ?? "#64748b"}22`, color: e.color ?? "#64748b" }}>
                      <CalendarClock className="h-[18px] w-[18px]" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[10.5px] font-semibold uppercase tracking-wide text-text-3">{ARTIFACT_KINDS.event.label}</span>
                      <span className="mt-0.5 flex min-w-0 items-center gap-2">
                        <span className="truncate font-semibold">{e.name}</span>
                        <Badge variant={e.status === "active" ? "default" : "secondary"}>{e.status === "active" ? "Activo" : "En pausa"}</Badge>
                      </span>
                      <span className="mt-1 block text-xs text-text-3">
                        {MODALITY_LABEL[e.modality]} · {e.durationMinutes} min
                        {e.pricingMode !== "free" && ` · ${PRICING_LABEL[e.pricingMode].toLowerCase()} ${money(e.priceCents, e.currency)}`}
                        {e.upcomingBookings > 0 && ` · ${e.upcomingBookings} por venir`}
                      </span>
                      <span className="mt-0.5 block text-xs text-text-3">
                        Aviso {minutesLabel(e.minNoticeMinutes).toLowerCase()} · hasta {e.maxAdvanceDays} días
                        {e.serviceName && ` · Servicio: ${e.serviceName}`}
                      </span>
                      <span className="mt-0.5 block text-xs text-text-3">
                        {hoursSummary(e.customHours) ? `Horario propio: ${hoursSummary(e.customHours)}` : "Horario del negocio"}
                      </span>
                    </span>
                  </button>
                  <div className="mt-2.5">
                    <LinkChip url={url || path} />
                  </div>
                  {e.problem && (
                    <p role="alert" className="mt-1.5 text-xs text-danger-text">
                      {e.problem}
                    </p>
                  )}
                  {confirm?.key === e.id && confirm.from === "card" ? (
                    <div className="mt-2.5">
                      <ConfirmBar
                        question={`¿Borrar «${e.name}»? El enlace dejará de funcionar.${e.upcomingBookings > 0 ? ` Sus ${e.upcomingBookings} citas por venir se conservan.` : ""}`}
                        busy={busyId === e.id}
                        onConfirm={() => void removeConfirmed()}
                        onCancel={() => setConfirm(null)}
                      />
                    </div>
                  ) : (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <CopyLink url={url || path} />
                      <a href={path} target="_blank" rel="noopener noreferrer" className={openLinkClass}>
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden /> Abrir
                      </a>
                      <Button size="sm" variant="outline" disabled={busyId === e.id} onClick={() => void toggle(e)}>
                        {e.status === "active" ? <Pause className="h-3.5 w-3.5" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
                        {e.status === "active" ? "Pausar" : "Activar"}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => select({ kind: "event", id: e.id })}>
                        <Pencil className="h-3.5 w-3.5" aria-hidden /> Editar
                      </Button>
                      <Button size="sm" variant="outline" aria-label={`Borrar ${e.name}`} onClick={() => setConfirm({ key: e.id, from: "card" })}>
                        <Trash2 className="h-3.5 w-3.5" aria-hidden /> Borrar
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        {/* Panel de edición: un cajón a la derecha, encima del listado (que ocupa todo el ancho). */}
        {panelOpen &&
          origin !== "" &&
          createPortal(
            <div className="fixed inset-0 z-50 flex justify-end">
              <button type="button" aria-label="Cerrar el panel" tabIndex={-1} className="absolute inset-0 bg-black/40" onClick={() => select(null)} />
              <aside
                role="dialog"
                aria-modal="true"
                aria-label="Edición del recurso"
                className={cn(
                  "relative h-full w-full overflow-y-auto border-l bg-background p-4 shadow-2xl sm:p-6",
                  // El creador de eventos es una columna angosta (como Calendly): el cajón mide lo que el contenido necesita
                  // y sus botones quedan fijos abajo.
                  selection?.kind === "new-event" ? "flex flex-col pb-0 sm:max-w-[30rem] sm:pb-0" : "sm:max-w-2xl lg:max-w-3xl"
                )}
              >
            <div className={cn("space-y-4", selection?.kind === "new-event" && "flex min-h-0 flex-1 flex-col space-y-0")}>
              {selection?.kind !== "new-event" && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => select(null)}
                    className="mb-1 inline-flex items-center gap-1 text-sm font-semibold text-text-2 hover:text-foreground sm:hidden"
                  >
                    <ArrowLeft className="h-4 w-4" aria-hidden /> Volver al listado
                  </button>
                  <h3 className="text-base font-bold">
                    {selectedEvent?.name ?? "Evento"}
                  </h3>
                  <p className="text-sm text-text-3">
                    Lo que tus clientes reservan desde un enlace. Usa el horario, el equipo y los bloqueos de tu agenda.
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {selectedEvent && (
                    <Button size="sm" variant="outline" aria-label={`Borrar ${selectedEvent.name}`} disabled={busyId === selectedEvent.id} onClick={() => setConfirm({ key: selectedEvent.id, from: "panel" })}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden /> Borrar
                    </Button>
                  )}
                  <Button size="sm" variant="outline" onClick={() => select(null)}>
                    <X className="h-3.5 w-3.5" aria-hidden /> Cerrar
                  </Button>
                </div>
              </div>
              )}

              {confirm?.from === "panel" && (
                <ConfirmBar
                  question={`¿Borrar «${selectedEvent?.name ?? "este evento"}»? El enlace dejará de funcionar.${selectedEvent && selectedEvent.upcomingBookings > 0 ? ` Sus ${selectedEvent.upcomingBookings} citas por venir se conservan.` : ""}`}
                  busy={busyId === confirm.key}
                  onConfirm={() => void removeConfirmed()}
                  onCancel={() => setConfirm(null)}
                />
              )}

              {notice && (
                <p role="status" className="rounded-md border border-success-soft bg-success-tint px-3 py-2 text-sm text-success-text">
                  {notice}
                </p>
              )}

              {missing && <p className="text-sm text-text-3">Ese evento ya no existe. Elige otro del listado.</p>}

              {selection?.kind === "new-event" && (
                <EventWizard
                  key="new"
                  refs={refs}
                  currency={currency}
                  orgSlug={orgSlug}
                  hostName={hostName}
                  takenSlugs={events.map((e) => e.slug)}
                  onClose={() => select(null)}
                  onSaved={(s) => void onSaved(s)}
                  onDirtyChange={onDirtyChange}
                />
              )}
              {selectedEvent && (
                <EventEditor
                  key={`${selectedEvent.id}-${version}`}
                  event={selectedEvent}
                  refs={refs}
                  currency={currency}
                  onClose={() => select(null)}
                  onSaved={(s) => void onSaved(s)}
                  onDirtyChange={onDirtyChange}
                />
              )}
            </div>
              </aside>
            </div>,
            document.body
          )}
      </div>
    </div>
  );
}
