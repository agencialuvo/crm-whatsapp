"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch, describeError } from "@/components/negocio/api";
import { BirthdaysSection } from "@/components/negocio/dashboard-birthdays";
import { FiltersButton, FiltersPanel } from "@/components/negocio/filters-disclosure";
import { BreakEvenCard } from "@/components/negocio/dashboard-break-even";
import { FunnelCards } from "@/components/negocio/dashboard-funnel";
import { RepurchaseCard } from "@/components/negocio/dashboard-insights";
import {
  KpiCard,
  PaymentMix,
  percentChange,
  TeamBars,
  TopItems,
  type Trend,
} from "@/components/negocio/dashboard-widgets";
import { RangePicker, type Range } from "@/components/results/range-picker";
import { Section } from "@/components/results/section";
import { TimeBars } from "@/components/results/time-bars";
import { itemFilterOptions } from "@/lib/salon/funnel";
import { money } from "@/lib/salon/format";
import { comparisonVersus, isPartialMonthRange } from "@/lib/salon/comparison-label";
import { dashboardPresets } from "@/lib/salon/period-presets";
import type { SaleOptionsDto, SalonDashboardDto } from "@/lib/salon/types";
import { cn } from "@/lib/utils";
import { PAGE_CONTAINER } from "@/lib/page-container";
import { SearchSelect } from "@/components/ui/search-select";


const FILTERS_OPEN_KEY = "panel-filtros-abiertos";

/**
 * Módulo SALON — panel ejecutivo (solo dueño/administrador).
 *
 * Un solo selector de fechas (Hoy, Ayer, Esta semana, Este mes, Mes pasado o fechas a mano; arranca en «Este mes»)
 * recalcula las tarjetas con su tendencia, los gráficos de ingresos, servicios y
 * métodos de pago, y el equipo; los cumpleaños son siempre los del mes en curso del negocio
 * (retención: a quién saludar), no dependen del rango.
 */
export function DashboardClient({
  currency,
  today,
}: {
  currency: string;
  today: string;
}) {
  // «Este mes» arranca del día 1 HASTA HOY: sin días que aún no pasan. «Mes completo» da el mes entero.
  const [range, setRange] = useState<Range>({ from: `${today.slice(0, 8)}01`, to: today });
  // Auditoría rápida: acota las tarjetas, el equipo y el ranking a un profesional.
  const [staffId, setStaffId] = useState("");
  const [staffOptions, setStaffOptions] = useState<SaleOptionsDto["staff"]>([]);
  // Filtro por servicio u oferta (`service`, `combo`, `service:<id>`, `combo:<id>`): acota tarjetas y gráfica.
  const [item, setItem] = useState("");
  const [itemOptions, setItemOptions] = useState<ReturnType<typeof itemFilterOptions>>([]);
  // Qué muestra la gráfica de tendencia.
  const [view, setView] = useState<"revenue" | "net">("revenue");
  // Solo presentación: oculta las comparativas de las tarjetas; no recarga ni toca rango ni filtros.
  const [compare, setCompare] = useState(true);
  const [data, setData] = useState<SalonDashboardDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const ctrlRef = useRef<AbortController | null>(null);
  // Las fechas (atajos y calendarios) están siempre a la vista. Solo los selectores de profesional y
  // servicio se pliegan con «Filtros»; plegar no borra nada: su valor vive aquí, no en la barra.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  // «Acotada»: hay un profesional o un servicio elegido (el rango se ve siempre, no necesita aviso).
  const filtersActive = staffId !== "" || item !== "";

  // Recuerda si la persona la dejó abierta (solo comodidad: sin almacenamiento, arranca plegada).
  useEffect(() => {
    try {
      if (window.localStorage.getItem(FILTERS_OPEN_KEY) === "1") setFiltersOpen(true);
    } catch {
      // Almacenamiento bloqueado: se queda plegada.
    }
  }, []);

  function toggleFilters() {
    setFiltersOpen((open) => {
      try {
        window.localStorage.setItem(FILTERS_OPEN_KEY, open ? "0" : "1");
      } catch {
        // Sin almacenamiento el cambio vale solo en pantalla.
      }
      return !open;
    });
  }

  function resetFilters() {
    setStaffId("");
    setItem("");
  }

  const load = useCallback(async (r: Range, staff: string, itemFilter: string) => {
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<SalonDashboardDto>(
        `/api/negocio/panel?from=${r.from}&to=${r.to}${staff ? `&staffId=${encodeURIComponent(staff)}` : ""}${itemFilter ? `&item=${encodeURIComponent(itemFilter)}` : ""}`,
        { signal: ctrl.signal }
      );
      if (ctrl.signal.aborted) return;
      setData(res);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(describeError(err));
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(range, staffId, item);
    return () => ctrlRef.current?.abort();
  }, [range, staffId, item, load]);

  // Los selectores de profesional y servicio se llenan una vez (no dependen de los filtros).
  useEffect(() => {
    let alive = true;
    apiFetch<SaleOptionsDto>("/api/negocio/opciones")
      .then((o) => {
        if (!alive) return;
        setStaffOptions(o.staff);
        setItemOptions(itemFilterOptions(o.services, o.combos));
      })
      .catch(() => {
        // Sin la lista no hay filtros por profesional ni servicio; el resto funciona igual.
      });
    return () => {
      alive = false;
    };
  }, []);

  const report = data?.report ?? null;
  const f = data?.funnel;
  // Con un filtro de profesional o de servicio los gastos del negocio no se reparten: lo que se grafica es
  // ingresos − comisiones, y se llama «ganancia antes de gastos» (nunca «ganancia neta»).
  const netName = filtersActive ? "ganancia antes de gastos" : "ganancia neta";

  return (
    <div className={`${PAGE_CONTAINER} space-y-5`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <RangePicker value={range} onChange={setRange} today={today} presets={dashboardPresets(today, { yesterday: true, monthToDate: true })} />
        <div className="flex items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={compare}
            aria-label="Comparar con el periodo anterior"
            onClick={() => setCompare((v) => !v)}
            data-testid="panel-compare-toggle"
            className="inline-flex h-9 items-center gap-2 rounded-md border border-border-strong bg-card px-3 text-sm font-medium text-text-2 hover:bg-muted"
          >
            <span
              aria-hidden
              className={`relative inline-block h-4 w-7 rounded-full transition-colors ${compare ? "bg-primary" : "bg-border-strong"}`}
            >
              <span
                className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${compare ? "left-3.5" : "left-0.5"}`}
              />
            </span>
            Comparar
          </button>
          <FiltersButton open={filtersOpen} onToggle={toggleFilters} active={filtersActive} controls={filtersId} />
        </div>
      </div>

      {/* Solo profesional y servicio se pliegan (ver `FiltersPanel`). Plegada, `-mb-5` anula el hueco que el
          `space-y-5` del panel dejaría alrededor de una altura 0. */}
      <FiltersPanel id={filtersId} open={filtersOpen} collapsedClassName="-mb-5">
        {staffOptions.length > 1 && (
          <div className="flex items-center gap-2">
            <label htmlFor="panel-staff" className="text-sm font-medium text-text-2">
              Profesional:
            </label>
            <SearchSelect
              id="panel-staff"
              value={staffId}
              onChange={setStaffId}
              options={staffOptions.map((m) => ({ value: m.id, label: m.name }))}
              emptyLabel="Todo el equipo"
              placeholder="Todo el equipo"
              searchPlaceholder="Buscar profesional…"
              className="w-48"
            />
          </div>
        )}
        {itemOptions.length > 2 && (
          <div className="flex items-center gap-2">
            <label htmlFor="panel-item" className="text-sm font-medium text-text-2">
              Servicio:
            </label>
            <SearchSelect
              id="panel-item"
              value={item}
              onChange={setItem}
              options={itemOptions}
              emptyLabel="Todos los servicios y ofertas"
              placeholder="Todos los servicios y ofertas"
              searchPlaceholder="Buscar servicio u oferta…"
              className="w-64"
            />
          </div>
        )}
        {filtersActive && (
          <Button variant="ghost" size="sm" onClick={resetFilters}>
            Restablecer
          </Button>
        )}
      </FiltersPanel>

      {isPartialMonthRange(range) && (
        <p className="-mt-2 text-xs text-text-3" data-testid="panel-partial-note">
          Viendo del {ddmm(range.from)} al {ddmm(range.to)}
          {range.to === today ? " (hasta hoy)" : ""}: los gastos fechados después de este tramo no entran en la ganancia neta.
          Para el mes entero, elige «Mes completo».
        </p>
      )}

      {item && (
        <p className="-mt-2 text-xs text-text-3">
          El filtro de servicio acota las tarjetas y la gráfica; métodos de pago, ranking y equipo muestran todo el
          periodo.
        </p>
      )}

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-danger-soft bg-danger-tint p-4 text-sm text-danger-text"
        >
          <p>{error}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void load(range, staffId, item)}>
            Reintentar
          </Button>
        </div>
      ) : (
        <section aria-label="Indicadores del periodo" aria-busy={loading} className="space-y-2.5 sm:space-y-3">
          <FunnelCards
            funnel={data?.funnel ?? null}
            previous={data?.comparison.funnel ?? null}
            versus={data ? comparisonVersus(data.comparison) : "vs. periodo anterior"}
            currency={currency}
            loading={loading}
            compare={compare}
            showCommissions={report?.teamInUse ?? true}
            commissionRulesConfigured={data?.commissionRulesConfigured ?? true}
            expenseSplit={data ? data.breakEven.operatingExpenses.range : null}
            partialRange={!!data && !data.breakEven.coversWholeMonth}
          >
            <KpiCard
              label="Ticket promedio"
              value={f ? (f.count > 0 ? money(Math.round(f.revenueCents / f.count), currency) : "—") : "…"}
              hint="ingresos ÷ atenciones"
              trend={compare ? trend(data, "ticket", currency) : undefined}
              loading={loading && !!report}
            />
            <KpiCard
              label="Atenciones"
              value={f ? String(f.count) : "…"}
              hint={
                data?.appointments != null
                  ? `${data.appointments} cita${data.appointments === 1 ? "" : "s"} en la agenda`
                  : "servicios cobrados en Caja"
              }
              trend={compare ? trend(data, "count", currency) : undefined}
              loading={loading && !!report}
            />
            <KpiCard
              label="Tasa de retención"
              value={data ? (data.retention.rate === null ? "—" : `${data.retention.rate}%`) : "…"}
              hint={
                data
                  ? data.retention.clients > 0
                    ? `${data.retention.returning} de ${data.retention.clients} clientes con 2 o más visitas`
                    : "sin clientes identificados en el periodo"
                  : undefined
              }
              trend={compare ? trend(data, "retention", currency) : undefined}
              loading={loading && !!report}
            />
          </FunnelCards>
        </section>
      )}

      {(data || !error) && (
        <>
          <BreakEvenCard
            data={data?.breakEven ?? null}
            currency={currency}
            loading={loading}
            filtersActive={filtersActive}
            range={range}
          />

          <div className="grid gap-5 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <Section
                title={`${view === "net" ? `${netName[0]!.toUpperCase()}${netName.slice(1)}` : "Ingresos"} por ${
                  data?.series.granularity === "month" ? "mes" : data?.series.granularity === "week" ? "semana" : "día"
                }`}
                hint={
                  view === "net"
                    ? item || staffId
                      ? "Ingresos − comisiones por tramo; con este filtro no se restan gastos. Rojo = pérdida."
                      : "Ingresos − comisiones − gastos por tramo: lo que de verdad dejó. Rojo = pérdida."
                    : "La tendencia de ventas en el periodo; pasa el cursor por una barra para ver el detalle."
                }
                loading={loading}
                hasData={data !== null}
                right={
                  <div className="flex gap-1" role="group" aria-label="Qué mostrar en la gráfica">
                    {(
                      [
                        ["revenue", "Ver ingresos"],
                        ["net", `Ver ${netName}`],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={view === key}
                        onClick={() => setView(key)}
                        className={cn(
                          "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          view === key
                            ? "border-brand bg-brand-tint text-brand-text"
                            : "text-text-2 hover:bg-accent hover:text-foreground"
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                }
              >
                {data && (
                  <TimeBars
                    title={
                      data.series.granularity === "month"
                        ? "Por mes"
                        : data.series.granularity === "week"
                          ? "Por semana (inicio)"
                          : "Por día"
                    }
                    unit={view === "net" ? netName : "ingresos"}
                    format={(v) => money(v, currency)}
                    points={data.series.points.map((p) => ({
                      bucket: p.bucket,
                      value: view === "net" ? p.netCents : p.revenueCents,
                      detail:
                        view === "net"
                          ? `${money(p.revenueCents, currency)} ingresos`
                          : `${p.count} ${p.count === 1 ? "atención" : "atenciones"}`,
                    }))}
                    emptyText={view === "net" ? "Sin ganancia en el periodo." : undefined}
                  />
                )}
              </Section>
            </div>
            <PaymentMix report={report} currency={currency} loading={loading} />
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <TopItems report={report} currency={currency} loading={loading} />
            <TeamBars report={report} currency={currency} loading={loading} />
          </div>

          <RepurchaseCard cycle={data?.repurchase ?? null} loading={loading} />

          <BirthdaysSection
            birthdays={data?.birthdays}
            currency={currency}
            loading={loading}
            hasData={data !== null}
            onChanged={() => void load(range, staffId, item)}
          />
        </>
      )}
    </div>
  );
}

/** dd/mm a partir de AAAA-MM-DD (sin pasar por Date). */
const ddmm = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

/** La tendencia de una tarjeta contra el periodo de comparación (mes anterior o tramo anterior). */
function trend(
  data: SalonDashboardDto | null,
  kind: "ticket" | "count" | "retention",
  currency: string
): Trend | undefined {
  if (!data) return undefined;
  const c = data.comparison;
  const t = data.funnel;
  const versus = comparisonVersus(c);
  if (kind === "count") {
    return { change: percentChange(t.count, c.count), unit: "%", versus, previous: String(c.count) };
  }
  if (kind === "ticket") {
    const now = t.count > 0 ? t.revenueCents / t.count : 0;
    const before = c.count > 0 ? c.revenueCents / c.count : 0;
    return {
      change: percentChange(now, before),
      unit: "%",
      versus,
      previous: before > 0 ? money(Math.round(before), currency) : "—",
    };
  }
  const rate = data.retention.rate;
  return {
    change: rate === null || c.retentionRate === null ? null : rate - c.retentionRate,
    unit: "pp",
    versus,
    previous: c.retentionRate === null ? "—" : `${c.retentionRate}%`,
  };
}
