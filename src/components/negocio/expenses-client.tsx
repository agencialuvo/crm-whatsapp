"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Pencil, Plus, Repeat, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTablePagination, DataTableToolbar } from "@/components/ui/data-table-pagination";
import { SearchInput } from "@/components/ui/search-input";
import { SearchSelect } from "@/components/ui/search-select";
import { useDataTable } from "@/components/ui/use-data-table";
import { apiFetch, describeError } from "@/components/negocio/api";
import { CopyFixedDialog } from "@/components/negocio/copy-fixed-dialog";
import { ExpenseDialog } from "@/components/negocio/expense-dialogs";
import { MakeRecurringDialog } from "@/components/negocio/make-recurring-dialog";
import { monthLabel } from "@/components/negocio/repeat-fields";
import { ConfirmDialog } from "@/components/negocio/modal";
import { RangePicker, type Range } from "@/components/results/range-picker";
import { Section } from "@/components/results/section";
import {
  expenseQuantityLabel,
  type ExpenseItemDto,
  type ExpensesReportDto,
} from "@/lib/salon/expenses";
import type { DeletedExpenseRecurrence, RecurrenceDto } from "@/lib/salon/recurrence";
import { matchesQuery } from "@/lib/search";
import { money } from "@/lib/salon/format";
import { endOfMonth } from "@/lib/salon/period-presets";
import { addDaysISO } from "@/lib/time/slots";
import { PAGE_CONTAINER } from "@/lib/page-container";
import { cn } from "@/lib/utils";

/** Gastos por página por defecto; cada persona puede elegir otro número. */
const PAGE = 50;
const EXPENSE_NOUN = { one: "gasto", other: "gastos" };

function percentOf(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

/** dd/mm/aaaa a partir de un día AAAA-MM-DD (sin pasar por Date: no hay zona que lo mueva). */
function dayLabel(day: string): string {
  const [y, m, d] = day.split("-");
  return `${d}/${m}/${y}`;
}

/**
 * Atajos de Gastos. «Este mes» es el mes COMPLETO (del 1 al último día), igual que en el Panel: los gastos se
 * devengan, y uno fechado más adelante en el mes ya cuenta ahí (es el mes con el que se calcula el punto de
 * equilibrio del Panel). Las ventas no cambian: aún no existen las futuras.
 */
function expensePresets(today: string): { label: string; range: Range }[] {
  const first = `${today.slice(0, 8)}01`;
  const prevEnd = addDaysISO(first, -1);
  const nextFirst = addDaysISO(endOfMonth(today), 1);
  return [
    { label: "Este mes", range: { from: first, to: endOfMonth(today) } },
    { label: "Mes pasado", range: { from: `${prevEnd.slice(0, 8)}01`, to: prevEnd } },
    { label: "Próximo mes", range: { from: nextFirst, to: endOfMonth(nextFirst) } },
    { label: "7 días", range: { from: addDaysISO(today, -6), to: today } },
  ];
}

/**
 * Módulo SALON — egresos y gastos operativos (solo dueño/administrador).
 *
 * Responde a «¿cuánto me queda de verdad?»: lo que entró, lo que se llevó el
 * equipo en comisiones, lo que se gastó en operar y, al final, la ganancia neta. Los gastos son fijos o variables (insumos). Los días se cuentan en la zona
 * del negocio, no en la del navegador.
 */
export function ExpensesClient({
  currency,
  today,
  initialRange,
  initialKind,
  initialCopy,
}: {
  currency: string;
  today: string;
  /** Llega desde Caja: el periodo que se estaba revisando. */
  initialRange?: Range;
  /** Llega desde el Panel (Punto de equilibrio): «fixed» abre la lista solo con los fijos. */
  initialKind?: "fixed" | "variable";
  /** Abre «Copiar fijos del mes anterior» al entrar (el aviso del Panel lo pide con `?copiar=1`). */
  initialCopy?: boolean;
}) {
  const [range, setRange] = useState<Range>(
    // Abre en «Este mes» (completo): un gasto recién registrado con fecha de fin de mes no debe «desaparecer» de la lista.
    () => initialRange ?? expensePresets(today).find((p) => p.label === "Este mes")!.range
  );
  const presetList = useMemo(() => expensePresets(today), [today]);
  const [kindFilter, setKindFilter] = useState(initialKind ?? "");
  const [query, setQuery] = useState("");
  const [report, setReport] = useState<ExpensesReportDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copying, setCopying] = useState(initialCopy ?? false);
  const [editing, setEditing] = useState<ExpenseItemDto | "new" | null>(null);
  const [deleting, setDeleting] = useState<ExpenseItemDto | null>(null);
  const [recurring, setRecurring] = useState<ExpenseItemDto | null>(null);
  const [stopping, setStopping] = useState<{ id: string; name: string } | null>(null);
  const [recurrences, setRecurrences] = useState<RecurrenceDto[]>([]);
  // Un gasto guardado con una fecha fuera del rango que se está viendo: se avisa, sin mover el rango.
  const [moved, setMoved] = useState<string | null>(null);
  // Eliminar la regla de una repetición, las terminadas (ocultas por defecto) y el aviso al borrar un gasto de una repetición.
  const [deletingRule, setDeletingRule] = useState<{ id: string; name: string } | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  const [ruleHint, setRuleHint] = useState<DeletedExpenseRecurrence | null>(null);
  const ctrlRef = useRef<AbortController | null>(null);

  const load = useCallback(async (r: Range, kind: string) => {
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ from: r.from, to: r.to });
      if (kind) qs.set("kind", kind);
      const data = await apiFetch<ExpensesReportDto>(`/api/negocio/gastos?${qs}`, {
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      setReport(data);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(describeError(err));
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(range, kindFilter);
    return () => ctrlRef.current?.abort();
  }, [range, kindFilter, load]);

  useEffect(() => {
    setMoved(null);
  }, [range]);

  const items = useMemo(() => report?.items ?? [], [report]);
  // Búsqueda local por concepto o nota, sobre los gastos ya cargados del periodo.
  const filteredItems = useMemo(
    () => items.filter((g) => matchesQuery(query, { text: [g.name, g.notes] })),
    [items, query]
  );
  const table = useDataTable(filteredItems, {
    view: "gastos",
    defaultPageSize: PAGE,
    resetKey: `${range.from}|${range.to}|${kindFilter}|${query}`,
  });

  const loadRecurrences = useCallback(async () => {
    try {
      const r = await apiFetch<{ recurrences: RecurrenceDto[] }>("/api/negocio/gastos/recurrentes");
      setRecurrences(r.recurrences);
    } catch {
      // La lista de repeticiones es un apoyo: si falla, la pantalla sigue.
    }
  }, []);

  useEffect(() => {
    void loadRecurrences();
  }, [loadRecurrences]);

  const reload = useCallback(() => {
    void load(range, kindFilter);
    void loadRecurrences();
  }, [load, range, kindFilter, loadRecurrences]);

  async function stopRepeat(id: string) {
    const r = await apiFetch<{ result: "ended" | "deleted" | "already_ended"; endMonth: string | null }>(
      `/api/negocio/gastos/recurrentes/${id}/detener`,
      { method: "POST" }
    );
    setNotice(
      r.result === "already_ended"
        ? "Esa repetición ya no crea más gastos."
        : r.result === "deleted"
          ? "Repetición eliminada: aún no había empezado y no había creado ningún gasto."
          : `Repetición detenida. El gasto de ${monthLabel(r.endMonth ?? today.slice(0, 7))} ya existe y se queda; desde el mes siguiente ya no se crearán más.`
    );
    reload();
  }

  async function removeRule(id: string) {
    const r = await apiFetch<{ name: string; keptExpenses: number }>(`/api/negocio/gastos/recurrentes/${id}`, { method: "DELETE" });
    setRuleHint(null);
    setNotice(
      `Repetición «${r.name}» eliminada. ${
        r.keptExpenses === 0
          ? "No había gastos creados por ella."
          : `Los ${r.keptExpenses === 1 ? "1 gasto ya creado se queda" : `${r.keptExpenses} gastos ya creados se quedan`} como gastos fijos normales.`
      } No se crearán más.`
    );
    reload();
  }

  async function removeExpense(item: ExpenseItemDto) {
    const r = await apiFetch<{ ok: true; recurrence: DeletedExpenseRecurrence | null }>(`/api/negocio/gastos/${item.id}`, {
      method: "DELETE",
    });
    setNotice("Gasto borrado.");
    // Si venía de una repetición que sigue creando gastos, se avisa y se ofrece detenerla o eliminarla.
    setRuleHint(r.recurrence?.canStop ? r.recurrence : null);
    if (r.recurrence && !r.recurrence.canStop) {
      setNotice(`Gasto borrado. Venía de la repetición «${r.recurrence.name}», que ya no crea más gastos.`);
    }
    reload();
  }

  const s = report?.summary;
  // Sin equipo (ni comisiones históricas) la tarjeta «Comisiones del equipo» siempre sería cero: no se muestra.
  const showCommissions = report?.teamInUse ?? true;
  const revenue = s?.revenueCents ?? 0;
  const negative = (s?.realNetCents ?? 0) < 0;
  // La barra reparte los ingresos: comisiones, gastos y lo que de verdad queda.
  const commissionsPct = percentOf(s?.commissionsCents ?? 0, revenue);
  const expensesPct = percentOf(s?.expensesCents ?? 0, revenue);
  const realPct = Math.max(0, 100 - commissionsPct - expensesPct);

  return (
    <div className={`${PAGE_CONTAINER} space-y-5`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <RangePicker value={range} onChange={setRange} today={today} presets={presetList} />
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setCopying(true)}>
            <Copy className="h-4 w-4" aria-hidden />
            Copiar fijos del mes anterior
          </Button>
          <Button onClick={() => setEditing("new")}>
            <Plus className="h-4 w-4" aria-hidden />
            Registrar gasto
          </Button>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="flex items-start justify-between gap-3 rounded-md border border-success-soft bg-success-tint px-3 py-2.5 text-sm text-success-text"
        >
          <p>{notice}</p>
          <button
            type="button"
            aria-label="Cerrar el aviso"
            onClick={() => setNotice(null)}
            className="shrink-0 rounded-sm p-0.5 hover:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}

      {moved && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning-soft bg-warning-tint px-3 py-2.5 text-sm text-warning-text"
        >
          <p>
            El gasto quedó con fecha del <strong>{dayLabel(moved)}</strong>, fuera del rango que estás viendo, por eso no aparece en
            esta lista.
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setRange({ from: `${moved.slice(0, 8)}01`, to: endOfMonth(moved) });
                setMoved(null);
              }}
            >
              Ver ese mes
            </Button>
            <button
              type="button"
              aria-label="Cerrar el aviso"
              onClick={() => setMoved(null)}
              className="rounded-sm p-0.5 hover:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
      )}

      {ruleHint && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning-soft bg-warning-tint px-3 py-2.5 text-sm text-warning-text"
        >
          <p>
            Ese gasto venía de la repetición <strong>{ruleHint.name}</strong>, que <strong>sigue activa</strong>: el mes que viene se
            creará de nuevo. Si ya no quieres que se repita, deténla o elimínala.
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setStopping({ id: ruleHint.id, name: ruleHint.name });
                setRuleHint(null);
              }}
            >
              Detener repetición
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setDeletingRule({ id: ruleHint.id, name: ruleHint.name });
                setRuleHint(null);
              }}
            >
              Eliminar repetición
            </Button>
            <button
              type="button"
              aria-label="Cerrar el aviso"
              onClick={() => setRuleHint(null)}
              className="rounded-sm p-0.5 hover:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
      )}

      {error && !report ? (
        <div className="rounded-lg border border-danger-soft bg-danger-tint p-4 text-sm text-danger-text">
          <p>{error}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={reload}>
            Reintentar
          </Button>
        </div>
      ) : (
        <>
          <section aria-label="Ingresos contra gastos" aria-busy={loading}>
            <div
              className={cn(
                "grid grid-cols-2 gap-2.5 transition-opacity sm:gap-3",
                showCommissions ? "lg:grid-cols-5" : "lg:grid-cols-4",
                loading && report && "opacity-60"
              )}
            >
              <Tile label="Ingresos" value={s ? money(s.revenueCents, currency) : "…"} />
              {showCommissions && (
                <Tile
                  label="Comisiones del equipo"
                  value={s ? money(s.commissionsCents, currency) : "…"}
                  hint={s ? `${commissionsPct}% de los ingresos` : undefined}
                />
              )}
              <Tile
                label="Ganancia antes de gastos"
                value={s ? money(s.netBeforeExpensesCents, currency) : "…"}
                hint="ingresos − comisiones"
              />
              <Tile
                label="Gastos operativos"
                value={s ? money(s.expensesCents, currency) : "…"}
                hint={s ? `${expensesPct}% de los ingresos` : undefined}
              />
              <Tile
                strong
                negative={negative}
                label="Ganancia neta"
                value={s ? money(s.realNetCents, currency) : "…"}
                hint="ingresos − comisiones − gastos"
              />
            </div>

            {s && revenue > 0 && (
              <div className="mt-3 rounded-md border bg-subtle px-3 py-3">
                <p className="mb-2 text-xs font-medium text-text-2">
                  A dónde va lo que entra
                </p>
                <div
                  className="flex h-3 w-full overflow-hidden rounded-full bg-border"
                  role="img"
                  aria-label={`Comisiones ${commissionsPct}%, gastos ${expensesPct}%, ganancia neta ${negative ? 0 : realPct}%`}
                >
                  <span className="bg-brand-soft" style={{ width: `${Math.min(commissionsPct, 100)}%` }} />
                  <span
                    className="bg-warning"
                    style={{ width: `${Math.min(expensesPct, 100 - Math.min(commissionsPct, 100))}%` }}
                  />
                  <span className="bg-success" style={{ width: `${negative ? 0 : realPct}%` }} />
                </div>
                <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-text-2">
                  {showCommissions && (
                    <li className="flex items-center gap-1.5">
                      <span aria-hidden className="h-2 w-2 rounded-full bg-brand-soft" />
                      Comisiones {commissionsPct}%
                    </li>
                  )}
                  <li className="flex items-center gap-1.5">
                    <span aria-hidden className="h-2 w-2 rounded-full bg-warning" />
                    Gastos {expensesPct}%
                  </li>
                  <li className="flex items-center gap-1.5">
                    <span aria-hidden className="h-2 w-2 rounded-full bg-success" />
                    Ganancia neta {negative ? "negativa" : `${realPct}%`}
                  </li>
                </ul>
                {negative && (
                  <p className="mt-2 text-xs text-danger-text">
                    En este periodo se gastó más de lo que quedó después de las comisiones.
                  </p>
                )}
              </div>
            )}
          </section>

          <div>
            <Section
              title="Fijos y variables"
              hint="Cuánto del gasto del periodo es fijo y cuánto es variable."
              loading={loading}
              hasData={report !== null}
              empty={report?.summary.expensesCents === 0}
              emptyText="Sin gastos en este periodo."
            >
              <ul className="space-y-3">
                {report &&
                  (
                    [
                      ["Gastos fijos", report.summary.byKind.fixed],
                      ["Variables / insumos", report.summary.byKind.variable],
                    ] as const
                  ).map(([label, k]) => {
                    const pct = percentOf(k.totalCents, report.summary.expensesCents);
                    return (
                      <li key={label}>
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                          <span className="truncate font-medium">{label}</span>
                          <span className="shrink-0 tabular-nums">
                            {money(k.totalCents, currency)}{" "}
                            <span className="text-xs text-text-3">· {pct}%</span>
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-border">
                          <span className="block h-full bg-warning" style={{ width: `${pct}%` }} />
                        </div>
                        <p className="mt-0.5 text-xs text-text-3">
                          {k.count} gasto{k.count === 1 ? "" : "s"}
                        </p>
                      </li>
                    );
                  })}
              </ul>
            </Section>

          </div>

          {recurrences.length > 0 && (
            <Section
              title="Gastos fijos recurrentes"
              hint="Se crean solos cada mes con la misma fecha y monto. Detener o eliminar la regla no borra los gastos ya creados."
              loading={false}
              hasData
            >
              {recurrences.some((r) => r.duplicateName) && (
                <p role="alert" className="mb-3 rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
                  Hay repeticiones con el mismo nombre: cada mes se crearía un gasto por cada una. Detén o elimina las que sobren.
                </p>
              )}
              {(() => {
                const current = recurrences.filter((r) => r.status !== "ended");
                const ended = recurrences.filter((r) => r.status === "ended");
                const visible = showEnded ? [...current, ...ended] : current;
                return (
                  <>
                    {current.length === 0 && (
                      <p className="mb-2 text-sm text-text-2">No hay repeticiones vigentes.</p>
                    )}
                    <ul className="divide-y">
                      {visible.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm">
                          <span className="min-w-0">
                            <span className="block truncate font-medium">
                              {r.name}
                              {r.duplicateName && (
                                <span className="ml-2 rounded-full border border-warning-soft bg-warning-tint px-1.5 py-0.5 align-middle text-[10px] font-semibold text-warning-text">
                                  Nombre repetido
                                </span>
                              )}
                            </span>
                            <span className="block text-xs text-text-3">
                              Día {r.dayOfMonth} · desde {monthLabel(r.startMonth)} ·{" "}
                              {r.endMonth ? `hasta ${monthLabel(r.endMonth)}` : "hasta detenerla"} ·{" "}
                              {r.generated === 1 ? "1 mes creado" : `${r.generated} meses creados`}
                            </span>
                            <span className="block text-xs text-text-3">
                              {r.status === "upcoming" && "Aún no empieza."}
                              {r.status === "active" && "Vigente."}
                              {r.status === "ending" && r.endMonth && `Último mes: ${monthLabel(r.endMonth)}. Desde el siguiente ya no se crean más.`}
                              {r.status === "ended" && "Terminada: ya no crea gastos."}
                            </span>
                          </span>
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="tabular-nums font-semibold">{money(r.totalPriceCents, currency)}</span>
                            {(r.status === "active" || r.status === "upcoming") && (
                              <Button variant="outline" size="sm" onClick={() => setStopping({ id: r.id, name: r.name })}>
                                Detener repetición
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="sm"
                              aria-label={`Eliminar la repetición ${r.name}`}
                              onClick={() => setDeletingRule({ id: r.id, name: r.name })}
                            >
                              <Trash2 className="h-4 w-4 text-danger-text" aria-hidden />
                              Eliminar
                            </Button>
                          </span>
                        </li>
                      ))}
                    </ul>
                    {ended.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowEnded((v) => !v)}
                        aria-expanded={showEnded}
                        className="mt-2 text-xs font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {showEnded ? "Ocultar terminadas" : `Ver terminadas (${ended.length})`}
                      </button>
                    )}
                  </>
                );
              })()}
            </Section>
          )}

          <Section
            title="Gastos"
            hint="Del más reciente al más antiguo."
            loading={loading}
            hasData={report !== null}
            error={error}
            empty={report?.items.length === 0}
            emptyText={
              kindFilter
                ? "No hay gastos con ese filtro en este periodo."
                : "Todavía no hay gastos en este periodo. Usa «Registrar gasto» para anotar uno."
            }
            right={
              <div className="flex flex-wrap items-center gap-2">
                <SearchInput
                  value={query}
                  onChange={setQuery}
                  placeholder="Buscar por concepto o nota..."
                  ariaLabel="Buscar gastos"
                  className="w-64 max-w-full"
                />
                <SearchSelect
                  value={kindFilter}
                  onChange={setKindFilter}
                  ariaLabel="Filtrar por tipo"
                  options={[
                    { value: "fixed", label: "Gastos fijos" },
                    { value: "variable", label: "Variables / insumos" },
                  ]}
                  emptyLabel="Todos los tipos"
                  emptyShowsPlaceholder
                  placeholder="Todos los tipos"
                  searchPlaceholder="Buscar tipo…"
                  className="w-48"
                />
              </div>
            }
          >
            {report && (
              <>
                {report.truncated && (
                  <p className="mb-3 rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
                    Se muestran los {report.items.length} gastos más recientes. Los totales de arriba
                    incluyen todos; acota el rango para ver el detalle completo.
                  </p>
                )}
                {filteredItems.length === 0 ? (
                  <p className="rounded-md border border-dashed px-4 py-8 text-center text-sm text-text-2">
                    No se encontraron resultados.
                  </p>
                ) : (
                <>
                <DataTableToolbar {...table.pagination} noun={EXPENSE_NOUN} />
                <div className="relative -mx-4 overflow-x-auto sm:-mx-5">
                  <table className="w-full min-w-[620px] text-sm">
                    <thead>
                      <tr className="border-y bg-subtle text-left text-xs font-semibold text-text-2">
                        <th scope="col" className="px-4 py-2 sm:pl-5">Fecha</th>
                        <th scope="col" className="px-2 py-2">Gasto</th>
                        <th scope="col" className="px-2 py-2 text-right">Cantidad</th>
                        <th scope="col" className="px-2 py-2 text-right">Precio</th>
                        <th scope="col" className="px-2 py-2 sm:pr-5">
                          <span className="sr-only">Acciones</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.map((g) => (
                        <tr key={g.id} className="border-b last:border-0 hover:bg-row-hover">
                          <td className="whitespace-nowrap px-4 py-2 tabular-nums text-text-2 sm:pl-5">
                            {dayLabel(g.expenseDate)}
                          </td>
                          <td className="max-w-[16rem] px-2 py-2">
                            <span className="block truncate font-medium">
                              {g.name}
                              <span className="ml-2 rounded-full border px-1.5 py-0.5 align-middle text-[10px] font-semibold text-text-2">
                                {g.isFixed ? "Fijo" : "Variable"}
                              </span>
                              {g.recurrence && (
                                <span
                                  className="ml-1 rounded-full border border-brand-soft bg-brand-tint px-1.5 py-0.5 align-middle text-[10px] font-semibold text-brand-text"
                                  title={
                                    g.recurrence.ending
                                      ? "Es su último mes: el gasto de este mes ya existe y desde el siguiente no se crean más"
                                      : g.recurrence.endMonth
                                        ? `Se repite hasta ${monthLabel(g.recurrence.endMonth)}`
                                        : "Se repite cada mes hasta detenerlo"
                                  }
                                >
                                  {g.recurrence.ending && g.recurrence.endMonth
                                    ? `Recurrente · último mes: ${monthLabel(g.recurrence.endMonth)}`
                                    : "Recurrente"}
                                </span>
                              )}
                            </span>
                            {g.notes && <span className="block truncate text-xs text-text-3">{g.notes}</span>}
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                            {(() => {
                              const q = g.isFixed ? null : expenseQuantityLabel(g);
                              return q ? (
                                <>
                                  {q.main}
                                  {q.sub && <span className="block text-xs text-text-3">{q.sub}</span>}
                                </>
                              ) : (
                                "—"
                              );
                            })()}
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right font-semibold tabular-nums">
                            {money(g.totalPriceCents, currency)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 text-right sm:pr-5">
                            {g.isFixed && !g.recurrence && (
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Hacer recurrente el gasto ${g.name}`}
                                title="Hacer recurrente"
                                onClick={() => setRecurring(g)}
                              >
                                <Repeat className="h-4 w-4" aria-hidden />
                              </Button>
                            )}
                            {g.recurrence?.canStop && (
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Detener la repetición de ${g.name}`}
                                title="Detener repetición"
                                onClick={() => setStopping({ id: g.recurrence!.id, name: g.name })}
                              >
                                <Repeat className="h-4 w-4 text-warning-text" aria-hidden />
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Editar el gasto ${g.name}`}
                              title="Editar gasto"
                              onClick={() => setEditing(g)}
                            >
                              <Pencil className="h-4 w-4" aria-hidden />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Borrar el gasto ${g.name}`}
                              title="Borrar gasto"
                              onClick={() => setDeleting(g)}
                            >
                              <Trash2 className="h-4 w-4 text-danger-text" aria-hidden />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <DataTablePagination {...table.pagination} noun={EXPENSE_NOUN} label="Paginación de gastos" />
                </>
                )}
              </>
            )}
          </Section>
        </>
      )}

      {editing && (
        <ExpenseDialog
          item={editing === "new" ? null : editing}
          currency={currency}
          today={today}
          onClose={() => setEditing(null)}
          onSaved={({ date, templateUpdated }) => {
            const wasNew = editing === "new";
            setEditing(null);
            setNotice(
              (wasNew ? "Gasto registrado." : "Gasto actualizado.") +
                (templateUpdated ? " La repetición también se actualizó para los meses siguientes." : "")
            );
            setMoved(date < range.from || date > range.to ? date : null);
            reload();
          }}
        />
      )}

      {copying && (
        <CopyFixedDialog
          currency={currency}
          onClose={() => setCopying(false)}
          onCopied={(n) => {
            setCopying(false);
            setNotice(n === 1 ? "Se copió 1 gasto fijo al mes en curso." : `Se copiaron ${n} gastos fijos al mes en curso.`);
            reload();
          }}
        />
      )}

      {recurring && (
        <MakeRecurringDialog
          item={recurring}
          currency={currency}
          today={today}
          onClose={() => setRecurring(null)}
          onDone={() => {
            setRecurring(null);
            setNotice("Listo: el gasto se repetirá cada mes.");
            reload();
          }}
        />
      )}

      {deletingRule && (
        <ConfirmDialog
          title="Eliminar repetición"
          message={
            <>
              ¿Eliminar la repetición <strong>{deletingRule.name}</strong>? Se borra solo la <strong>regla</strong>: ya no se
              crearán más gastos. Los gastos que ya se crearon <strong>no se borran</strong>: se quedan en la tabla como gastos
              fijos normales y las ganancias de los meses no cambian. Esta acción no se puede deshacer.
            </>
          }
          confirmLabel="Eliminar repetición"
          onClose={() => setDeletingRule(null)}
          onConfirm={() => removeRule(deletingRule.id)}
        />
      )}

      {stopping && (
        <ConfirmDialog
          title="Detener repetición"
          message={
            <>
              ¿Dejar de repetir <strong>{stopping.name}</strong>? Los gastos que ya se crearon se quedan como están (también
              el de este mes) y no se crearán más.
            </>
          }
          confirmLabel="Detener repetición"
          onClose={() => setStopping(null)}
          onConfirm={() => stopRepeat(stopping.id)}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title="Borrar gasto"
          message={
            <>
              ¿Borrar el gasto <strong>{deleting.name}</strong> por{" "}
              <strong>{money(deleting.totalPriceCents, currency)}</strong>? La ganancia neta del
              periodo se recalcula.
              {" "}
              No se puede deshacer.
              {deleting.recurrence && (
                <>
                  {" "}
                  Este gasto viene de una <strong>repetición</strong>
                  {deleting.recurrence.canStop
                    ? ": seguirá activa y el mes que viene se creará de nuevo (después podrás detenerla o eliminarla)."
                    : ", que ya no crea más gastos."}
                </>
              )}
            </>
          }
          confirmLabel="Borrar gasto"
          onClose={() => setDeleting(null)}
          onConfirm={() => removeExpense(deleting)}
        />
      )}
    </div>
  );
}

/** Tarjeta de cifra; la «real» va destacada y en rojo si es negativa. */
function Tile({
  label,
  value,
  hint,
  strong,
  negative,
}: {
  label: string;
  value: string;
  hint?: string;
  strong?: boolean;
  negative?: boolean;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-md border px-3 py-2.5",
        strong ? (negative ? "border-danger-soft bg-danger-tint" : "border-success-soft bg-success-tint") : "bg-subtle"
      )}
    >
      <p className="text-xs font-medium text-text-2">{label}</p>
      <p
        className={cn(
          "mt-0.5 truncate text-xl font-semibold tabular-nums",
          strong && (negative ? "text-danger-text" : "text-success-text")
        )}
      >
        {value}
      </p>
      {hint && <p className="mt-1 text-xs text-text-3">{hint}</p>}
    </div>
  );
}
