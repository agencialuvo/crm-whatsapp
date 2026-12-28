"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, Copy, Plus, Search, Trash2, Workflow, Zap } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DataTablePagination, DataTableToolbar } from "@/components/ui/data-table-pagination";
import { EmptyState } from "@/components/ui/empty-state";
import { SearchInput } from "@/components/ui/search-input";
import { Switch } from "@/components/ui/switch";
import { useDataTable } from "@/components/ui/use-data-table";
import { RefreshButton, StatsPanel, useAutomationStats } from "@/components/automatizaciones/stats-panel";
import { apiFetch, describeError } from "@/components/negocio/api";
import { ConfirmDialog } from "@/components/negocio/modal";
import { PAGE_CONTAINER } from "@/lib/page-container";
import { NEW_FLOW_NAME, NEW_FLOW_TRIGGER, activationBlock, flowMatchesQuery, triggerLabel, type FlowDto, type FlowListItem } from "@/lib/automation-dto";

/** Lista vacía estable mientras los flujos cargan. */
const NONE: never[] = [];

/**
 * Automatizaciones — los flujos del negocio: cuáles hay, cuándo se activan, cuántos pasos tienen y si están
 * encendidos. Desde aquí se crea uno nuevo (directo en el lienzo, sin ventana previa), se busca por nombre o
 * disparador y se enciende o apaga sin abrirlo.
 *
 * Encender exige al menos un paso: el interruptor lo avisa antes de pedirlo, y si el servidor lo rechazara
 * igual, su mensaje se muestra tal cual.
 */
export function AutomationsClient() {
  const router = useRouter();
  const [flows, setFlows] = useState<FlowListItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [toggling, setToggling] = useState<string | null>(null);
  const [removing, setRemoving] = useState<FlowListItem | null>(null);
  const [duplicating, setDuplicating] = useState<string | null>(null);
  const [openingCanvas, setOpeningCanvas] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Buscador: filtra por nombre, disparador y su resumen; al escribir, la tabla vuelve a la página 1 (`resetKey`).
  const visible = useMemo(() => (flows ?? NONE).filter((f) => flowMatchesQuery(f, query)), [flows, query]);
  const table = useDataTable(visible, { view: "automatizaciones", resetKey: query.trim() });
  const monitor = useAutomationStats(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const list = await apiFetch<{ flows: FlowListItem[] }>("/api/automations");
      setFlows(list.flows);
    } catch (err) {
      setLoadError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(flow: FlowListItem, active: boolean) {
    setActionError(null);
    // La misma regla del servidor, avisada antes de pedirla.
    const block = active ? activationBlock(flow.stepCount, flow.active) : null;
    if (block) {
      setActionError(`«${flow.name}»: ${block}`);
      return;
    }
    setToggling(flow.id);
    try {
      await apiFetch(`/api/automations/${flow.id}`, { method: "PATCH", json: { active } });
      setFlows((prev) => prev?.map((f) => (f.id === flow.id ? { ...f, active } : f)) ?? prev);
    } catch (err) {
      setActionError(describeError(err));
    } finally {
      setToggling(null);
    }
  }

  // Eliminar desde la lista: el servidor borra el flujo con sus pasos, su cola y su historial (cascada).
  async function removeFlow(flow: FlowListItem) {
    await apiFetch(`/api/automations/${flow.id}`, { method: "DELETE" });
    setFlows((prev) => prev?.filter((f) => f.id !== flow.id) ?? prev);
  }

  // Duplicar: la copia nace PAUSADA y con un nombre único; se queda en la lista (arriba, es la más reciente) y se avisa.
  async function duplicateFlow(flow: FlowListItem) {
    setActionError(null);
    setNotice(null);
    setDuplicating(flow.id);
    try {
      const { flow: copy } = await apiFetch<{ flow: FlowDto }>(`/api/automations/${flow.id}/duplicate`, { method: "POST" });
      await load();
      setNotice(`Se creó «${copy.name}». Está pausada: revísala y enciéndela cuando quieras.`);
    } catch (err) {
      setActionError(describeError(err));
    } finally {
      setDuplicating(null);
    }
  }

  // Abrir en el lienzo un flujo que está en lista: el servidor lo convierte (siempre se puede, no hay cambios sin guardar
  // en la lista) y se entra; el de «Modo Visual» del detalle, sin el paso intermedio.
  async function openInCanvas(flow: FlowListItem) {
    setActionError(null);
    setOpeningCanvas(flow.id);
    try {
      await apiFetch(`/api/automations/${flow.id}/mode`, { method: "POST", json: { mode: "canvas" } });
      router.push(`/automatizaciones/${flow.id}`);
    } catch (err) {
      setActionError(describeError(err));
      setOpeningCanvas(null);
    }
  }

  // Crea el flujo ya en el lienzo (apagado, vacío, disparador manual) y entra: el nombre y el disparador se ajustan allí.
  async function createInCanvas() {
    setActionError(null);
    setCreating(true);
    try {
      const { flow } = await apiFetch<{ flow: FlowDto }>("/api/automations", {
        method: "POST",
        json: { name: NEW_FLOW_NAME, triggerType: NEW_FLOW_TRIGGER, editorMode: "canvas" },
      });
      router.push(`/automatizaciones/${flow.id}`);
    } catch (err) {
      setActionError(describeError(err));
      setCreating(false);
    }
  }

  const newButton = (
    <Button onClick={() => void createInCanvas()} disabled={creating}>
      <Plus className="h-4 w-4" aria-hidden />
      {creating ? "Creando…" : "Crear nuevo flujo"}
    </Button>
  );

  return (
    <div className={`${PAGE_CONTAINER} space-y-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-text-3">
          Mensajes y esperas que se ejecutan solos cuando pasa algo con un cliente: su cumpleaños, un cambio de
          etapa o un lead nuevo.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/automatizaciones/segmentos" className={buttonVariants({ variant: "outline" })}>
            Segmentos
          </Link>
          <Link href="/automatizaciones/pendientes" className={buttonVariants({ variant: "outline" })}>
            Envíos pendientes
          </Link>
          {newButton}
        </div>
      </div>

      {flows !== null && flows.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-[15px] font-bold tracking-tight">Estado del motor</h3>
            <RefreshButton
              loading={monitor.loading}
              updatedAt={monitor.updatedAt}
              onClick={() => void monitor.reload()}
            />
          </div>
          <StatsPanel
            stats={monitor.stats}
            error={monitor.error}
            loading={monitor.loading}
            onRetry={() => void monitor.reload()}
            scope="de tus flujos"
          />
        </div>
      )}

      {notice && (
        <p role="status" className="rounded-md border border-success-soft bg-success-tint px-3 py-2 text-sm text-success-text">
          {notice}
        </p>
      )}

      {actionError && (
        <p
          role="alert"
          className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text"
        >
          {actionError}
        </p>
      )}

      {loadError ? (
        <div className="rounded-lg border border-danger-soft bg-danger-tint p-4 text-sm text-danger-text">
          <p>{loadError}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void load()}>
            Reintentar
          </Button>
        </div>
      ) : flows === null ? (
        <div className="space-y-2" aria-busy aria-label="Cargando">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-14 animate-pulse rounded-lg border bg-subtle" />
          ))}
        </div>
      ) : flows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border-strong bg-card py-8">
          <EmptyState
            icon={Zap}
            title="Aún no tienes automatizaciones"
            description="Crea tu primer flujo, por ejemplo un saludo automático el día del cumpleaños de tus clientes."
            action={newButton}
          />
        </div>
      ) : (
        <>
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Buscar por nombre o disparador…"
            ariaLabel="Buscar automatizaciones"
            className="mb-3"
          />
          {visible.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border-strong bg-card py-8" data-testid="flows-no-results">
              <EmptyState
                icon={Search}
                title="Sin resultados"
                description={`Ningún flujo coincide con «${query.trim()}».`}
                action={
                  <Button variant="outline" onClick={() => setQuery("")}>
                    Limpiar búsqueda
                  </Button>
                }
              />
            </div>
          ) : (
          <>
          <DataTableToolbar {...table.pagination} noun={{ one: "flujo", other: "flujos" }} />
          <div className="relative overflow-x-auto rounded-lg border border-border-strong bg-card shadow-sm">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b bg-subtle text-left text-xs font-semibold text-text-2">
                  <th scope="col" className="px-4 py-2.5">
                    Nombre
                  </th>
                  <th scope="col" className="px-4 py-2.5">
                    Disparador
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right">
                    Pasos
                  </th>
                  <th scope="col" className="px-4 py-2.5">
                    Estado
                  </th>
                  <th scope="col" className="px-4 py-2.5">
                    <span className="sr-only">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {table.rows.map((f) => {
                  const block = activationBlock(f.stepCount, f.active);
                  return (
                    <tr key={f.id} className="border-b last:border-0">
                      <td className="px-4 py-3">
                        <Link
                          href={`/automatizaciones/${f.id}`}
                          className="font-medium underline-offset-2 hover:underline focus-visible:underline"
                        >
                          {f.name}
                        </Link>
                        <p className="mt-0.5 text-[11px] text-text-3" data-testid="flow-editor-mode">
                          {f.editorMode === "canvas" ? "Lienzo" : "Lista de pasos"}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <Badge variant="secondary">{triggerLabel(f.triggerType)}</Badge>
                        {f.triggerSummary && (
                          <p className="mt-1 max-w-[260px] whitespace-normal text-[11px] leading-snug text-text-3" data-testid="flow-trigger-summary">
                            {f.triggerSummary}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{f.stepCount}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <Switch
                            size="sm"
                            checked={f.active}
                            // Sin pasos no se puede encender; apagar siempre se puede.
                            disabled={toggling === f.id || block !== null}
                            label={`${f.active ? "Apagar" : "Encender"} «${f.name}»`}
                            onCheckedChange={(v) => void toggle(f, v)}
                          />
                          <span className="text-xs">
                            {f.active ? (
                              <Badge variant="success">Activo</Badge>
                            ) : (
                              <Badge variant="secondary">Pausado</Badge>
                            )}
                          </span>
                        </div>
                        {block && <p className="mt-1 text-[11px] text-text-3">Sin pasos: agrégalos para encenderlo.</p>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        {f.editorMode !== "canvas" && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Abrir «${f.name}» en el lienzo`}
                            title="Abrir en el lienzo (dibuja el flujo con ramas y saltos)"
                            disabled={openingCanvas === f.id}
                            onClick={() => void openInCanvas(f)}
                          >
                            <Workflow className="h-4 w-4" aria-hidden />
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Duplicar «${f.name}»`}
                          title="Duplicar (la copia nace pausada)"
                          disabled={duplicating === f.id}
                          onClick={() => void duplicateFlow(f)}
                        >
                          <Copy className="h-4 w-4" aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Eliminar «${f.name}»`}
                          title="Eliminar"
                          onClick={() => setRemoving(f)}
                        >
                          <Trash2 className="h-4 w-4 text-danger-text" aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Abrir «${f.name}»`}
                          onClick={() => router.push(`/automatizaciones/${f.id}`)}
                        >
                          <ChevronRight className="h-4 w-4" aria-hidden />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <DataTablePagination
            {...table.pagination}
            noun={{ one: "flujo", other: "flujos" }}
            label="Paginación de las automatizaciones"
          />
          </>
          )}
        </>
      )}

      {removing && (
        <ConfirmDialog
          title="Eliminar flujo"
          message={
            <>
              ¿Eliminar <strong>{removing.name}</strong>? Se borran también sus pasos, los mensajes pendientes y su historial de
              ejecución. Esta acción no se puede deshacer.
            </>
          }
          confirmLabel="Eliminar"
          onClose={() => setRemoving(null)}
          onConfirm={() => removeFlow(removing)}
        />
      )}
    </div>
  );
}
