"use client";

import Link from "next/link";
import { Section } from "@/components/results/section";
import { MONTH_NAMES, money } from "@/lib/salon/format";
import { COPY_FIXED_HREF, fixedExpensesHref, type BreakEvenDto, type BreakEvenProgress } from "@/lib/salon/break-even";
import { readBreakEven } from "@/lib/salon/break-even-view";
import { cn } from "@/lib/utils";

/**
 * Panel — Punto de Equilibrio: lo mínimo que hay que vender en el mes para cubrir los gastos fijos, la meta
 * diaria que sale de ahí y a qué ritmo se vende hoy. Las cuentas son de `src/lib/salon/break-even.ts`; aquí
 * solo se pintan. Es del negocio entero: no cambia con los filtros de profesional o servicio.
 *
 * La referencia es UNA: el equilibrio del mes. La meta diaria sale de él y el ritmo actual se compara con la
 * meta diaria; el avance del periodo se dice solo en porcentaje, para no poner dos «equilibrios» a la vista.
 */

const PROGRESS: Record<BreakEvenProgress, { label: string; badge: string; bar: string }> = {
  reached: { label: "Alcanzado", badge: "border-success-soft bg-success-tint text-success-text", bar: "bg-success-text" },
  on_track: { label: "En camino", badge: "border-warning-soft bg-warning-tint text-warning-text", bar: "bg-warning-text" },
  below: { label: "Por debajo", badge: "border-danger-soft bg-danger-tint text-danger-text", bar: "bg-danger-text" },
};

/** La barra de avance llena es el 100 % de la meta (no es un campo de porcentaje editable). */
const FULL_BAR = 100;

const plural = (n: number, one: string, other: string) => `${n} ${n === 1 ? one : other}`;

function monthLabel(month: string): string {
  const name = MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month;
  return `${name} ${month.slice(0, 4)}`;
}

/** dd/mm a partir de AAAA-MM-DD (sin pasar por Date). */
function shortDay(day: string): string {
  return `${day.slice(8, 10)}/${day.slice(5, 7)}`;
}

/**
 * De dónde salen los gastos fijos de la cuenta: los gastos del mes usado (el en curso o, de referencia, el
 * anterior), desplegables, y el enlace a Gastos con ese mes exacto y solo los fijos.
 */
function FixedExpensesOrigin({ data, currency }: { data: BreakEvenDto; currency: string }) {
  const o = data.fixedExpenses;
  if (o.count === 0) return null;
  return (
    <div className="space-y-2 text-xs text-text-2">
      {o.source === "projection" && (
        <p className="rounded-md border border-brand-soft bg-brand-tint px-3 py-2 text-brand-text">
          {monthLabel(o.month)} es un mes futuro: la cuenta usa lo que ya cargaste y proyecta tus gastos fijos recurrentes vigentes
          ({plural(o.recurringCount, "recurrente", "recurrentes")}). No se crea ningún gasto hasta que llegue el mes.
        </p>
      )}
      {o.reference && (
        <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-warning-text" data-testid="break-even-reference-note">
          {data.monthKind === "current" ? "Aún no hay gastos fijos este mes" : `No hay gastos fijos en ${monthLabel(data.month)}`}: la base es una{" "}
          <span className="font-semibold">referencia</span> con los que cargaste a mano en {monthLabel(o.month)} (
          {plural(o.count, "gasto", "gastos")}, {money(data.fixedExpensesMonthCents, currency)}). Los recurrentes terminados no se arrastran.{" "}
          {data.monthKind === "current" ? (
            <Link href={COPY_FIXED_HREF} className="font-semibold underline-offset-2 hover:underline" data-testid="break-even-copy-link">
              Copiar fijos del mes anterior
            </Link>
          ) : (
            <Link href={fixedExpensesHref(o)} className="font-semibold underline-offset-2 hover:underline">
              Ver en Gastos
            </Link>
          )}
        </p>
      )}
      {data.sparseFixedHint && (
        <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-warning-text" data-testid="break-even-sparse-note">
          Este mes llevas {money(data.fixedExpensesMonthCents, currency)} en fijos; en {monthLabel(data.sparseFixedHint.month)} cargaste{" "}
          {money(data.sparseFixedHint.previousCents, currency)} a mano ({plural(data.sparseFixedHint.previousCount, "gasto", "gastos")}). Si
          faltan por cargar, la meta está baja.{" "}
          <Link href={COPY_FIXED_HREF} className="font-semibold underline-offset-2 hover:underline">
            Copiar fijos del mes anterior
          </Link>
        </p>
      )}
      <details className="group rounded-md border bg-subtle px-3 py-2">
        <summary className="cursor-pointer select-none font-medium text-foreground">
          {o.reference ? `Gastos fijos de ${monthLabel(o.month)} (referencia)` : `Gastos fijos de ${monthLabel(o.month)}`} ·{" "}
          {plural(o.count, "gasto", "gastos")} · {money(data.fixedExpensesMonthCents, currency)}
        </summary>
        <p className="mt-1 text-text-3">
          {plural(o.recurringCount, "viene de una repetición", "vienen de una repetición")} · {plural(o.manualCount, "cargado a mano", "cargados a mano")}
        </p>
        <ul className="mt-2 divide-y">
          {o.lines.map((l) => (
            <li key={l.id} className="flex items-baseline justify-between gap-3 py-1">
              <span className="min-w-0 truncate">
                {l.name} <span className="text-text-3">· {shortDay(l.date)}</span>
                {l.projected ? (
                  <span className="ml-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold">Proyectado</span>
                ) : l.recurring ? (
                  <span className="ml-1 rounded-full border border-brand-soft bg-brand-tint px-1.5 py-0.5 text-[10px] font-semibold text-brand-text">
                    Recurrente
                  </span>
                ) : null}
              </span>
              <span className="shrink-0 tabular-nums font-medium text-foreground">{money(l.amountCents, currency)}</span>
            </li>
          ))}
        </ul>
        {o.truncated && (
          <p className="mt-1 text-text-3">Se listan los {o.lines.length} más grandes; la suma incluye los {o.count}.</p>
        )}
        <Link
          href={fixedExpensesHref(o)}
          className="mt-2 inline-block font-semibold text-primary underline-offset-2 hover:underline"
        >
          Ver en Gastos
        </Link>
      </details>
    </div>
  );
}

/**
 * La base de la cuenta frente a «Gastos operativos»: la base son SOLO los gastos fijos del mes; los variables
 * registrados (bebidas, insumos…) se suman en «Gastos operativos» pero no mueven la meta. Se dice cuánto hay de cada
 * uno en el mes y en el periodo elegido, y cuánto habría que vender para cubrir también los variables.
 */
function ExpensesRelation({ data, currency }: { data: BreakEvenDto; currency: string }) {
  const { month, range, withVariablesMonthlyCents } = data.operatingExpenses;
  const o = data.fixedExpenses;
  if (month.totalCents === 0 && range.totalCents === 0 && data.fixedExpensesMonthCents === 0) return null;
  const name = monthLabel(data.month);
  const baseNote =
    o.source === "reference"
      ? ` (referencia: los fijos cargados a mano en ${monthLabel(o.month)})`
      : o.source === "projection"
        ? " (incluye la proyección de tus fijos recurrentes)"
        : "";
  return (
    <details className="group rounded-md border bg-subtle px-3 py-2.5 text-xs text-text-2" data-testid="break-even-base-details">
      <summary className="cursor-pointer select-none font-medium text-foreground">
        Base de la cuenta y «Gastos operativos» · fijos de {name}
        {o.source === "reference" ? " (referencia)" : ""} · {money(data.fixedExpensesMonthCents, currency)}
      </summary>
      <dl className="mt-1.5 space-y-1">
        <div className="flex items-baseline justify-between gap-3">
          <dt>
            Base del punto de equilibrio: solo gastos fijos de {name}
            {baseNote}
          </dt>
          <dd className="shrink-0 tabular-nums font-semibold text-foreground">{money(data.fixedExpensesMonthCents, currency)}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt>
            Gastos registrados en {name}: fijos {money(month.fixedCents, currency)} + variables {money(month.variableCents, currency)}
          </dt>
          <dd className="shrink-0 tabular-nums font-medium text-foreground">{money(month.totalCents, currency)}</dd>
        </div>
        {withVariablesMonthlyCents !== null && (
          <div className="flex items-baseline justify-between gap-3">
            <dt>
              Referencia con {plural(month.variableCount, "gasto variable", "gastos variables")}: (fijos + variables) ÷ margen{" "}
              {Math.round(data.contributionMargin * 100)} %
            </dt>
            <dd className="shrink-0 tabular-nums font-medium text-foreground">{money(withVariablesMonthlyCents, currency)}</dd>
          </div>
        )}
        {!data.coversWholeMonth && (
          <div className="flex items-baseline justify-between gap-3">
            <dt>
              «Gastos operativos» del periodo elegido: fijos {money(range.fixedCents, currency)} + variables{" "}
              {money(range.variableCents, currency)}
            </dt>
            <dd className="shrink-0 tabular-nums font-medium text-foreground">{money(range.totalCents, currency)}</dd>
          </div>
        )}
      </dl>
      <p className="mt-1.5 text-text-3">
        {data.coversWholeMonth
          ? "«Gastos operativos» suma fijos y variables del periodo; la meta usa solo los fijos del mes."
          : `La meta usa los fijos de todo ${name}; «Gastos operativos» suma solo las fechas del rango.`}{" "}
        Los variables no cambian la meta ni se descuentan dos veces.
      </p>
    </details>
  );
}

function Stat({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  return (
    <div className="min-w-0 rounded-md border bg-subtle px-3 py-2.5">
      <p className="text-xs font-medium text-text-2">{label}</p>
      <p className={cn("mt-0.5 truncate tabular-nums", strong ? "text-2xl font-bold" : "text-xl font-semibold")}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-text-3">{hint}</p>}
    </div>
  );
}

export function BreakEvenCard({
  data,
  currency,
  loading,
  filtersActive,
  range,
}: {
  data: BreakEvenDto | null;
  currency: string;
  loading: boolean;
  /** Hay un filtro de profesional o de servicio: este bloque lo ignora y conviene decirlo. */
  filtersActive: boolean;
  /** El rango consultado (AAAA-MM-DD), para explicar cuando es un tramo y no el mes entero. */
  range?: { from: string; to: string };
}) {
  const d = data;
  const reading = d && range ? readBreakEven(d, range) : null;
  const p = reading ? PROGRESS[reading.progress] : d?.progress ? PROGRESS[d.progress] : null;

  return (
    <Section
      title="Punto de equilibrio"
      hint="Lo mínimo que debes vender en el mes para cubrir tus gastos fijos. Los variables se muestran aparte."
      loading={loading}
      hasData={d !== null}
    >
      {d && (
        <div className="space-y-4">
          {filtersActive && (
            <p className="rounded-md border bg-subtle px-3 py-2 text-xs text-text-2">
              El punto de equilibrio es de todo el negocio: no cambia con el filtro de profesional ni de servicio.
            </p>
          )}

          {d.crossesMonths && (
            <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text" data-testid="break-even-cross-month">
              El rango cruza de mes: la meta es la de {monthLabel(d.month)} (el mes de la fecha final) y los ingresos y días operativos
              pueden sumar dos meses. Para una lectura exacta, elige un solo mes.
            </p>
          )}

          {d.state === "no_fixed_costs" && (
            <p className="text-sm text-text-2">
              {d.fixedExpenses.endedRecurrences > 0
                ? `No hay gastos fijos vigentes en ${monthLabel(d.month)}: tus gastos recurrentes terminaron antes de este mes, así que no se arrastran. `
                : "Todavía no hay gastos fijos para calcularlo. "}
              Registra los que tengas (alquiler, luz, sueldos, publicidad…) en{" "}
              <Link href="/gastos" className="font-semibold text-primary underline-offset-2 hover:underline">
                Gastos
              </Link>{" "}
              marcándolos como fijos; si se repiten cada mes, elige «Repetición» y se crean solos.
              {d.monthKind === "current" && (
                <>
                  {" "}
                  O{" "}
                  <Link href={COPY_FIXED_HREF} className="font-semibold text-primary underline-offset-2 hover:underline">
                    copia los fijos del mes anterior
                  </Link>
                  .
                </>
              )}
            </p>
          )}

          {d.state === "invalid_margin" && (
            <div role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2.5 text-sm text-danger-text">
              Las comisiones ({Math.round(d.commissionRate * 100)} % de los ingresos) se llevan todo lo que entra, así que no hay
              margen para cubrir los gastos fijos y el punto de equilibrio no se puede calcular. Revisa los porcentajes de
              comisión del equipo.
            </div>
          )}

          {d.state === "ok" && d.monthlyBreakEvenCents !== null && d.dailyBreakEvenCents !== null && (
            <>
              {p && d.coveredPercent !== null && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className={cn("rounded-full border px-2.5 py-0.5 text-xs font-bold", p.badge)} data-testid="break-even-badge">
                      {reading?.label ?? p.label}
                    </span>
                    <p className="text-sm text-text-2">
                      Llevas el <span className="font-semibold tabular-nums text-foreground">{d.coveredPercent} %</span> de la meta{" "}
                      {d.coversWholeMonth ? "del periodo" : "prorrateada de este tramo"}
                    </p>
                  </div>
                  {reading && reading.monthPercent !== null && reading.monthRemainingCents !== null && !d.coversWholeMonth && (
                    <p className="text-sm text-text-2" data-testid="break-even-month-progress">
                      Del mes completo llevas el{" "}
                      <span className="font-semibold tabular-nums text-foreground">{reading.monthPercent} %</span> del punto de equilibrio
                      {reading.monthRemainingCents > 0 ? (
                        <>
                          : faltan{" "}
                          <span className="font-semibold tabular-nums text-foreground">{money(reading.monthRemainingCents, currency)}</span>{" "}
                          de {money(d.monthlyBreakEvenCents, currency)}.
                        </>
                      ) : (
                        ": ya está cubierto."
                      )}
                    </p>
                  )}
                  <div
                    className="h-2 overflow-hidden rounded-full bg-border"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={FULL_BAR}
                    aria-valuenow={Math.min(FULL_BAR, d.coveredPercent)}
                    aria-label="Avance del periodo frente a la meta"
                  >
                    <div className={cn("h-full rounded-full", p.bar)} style={{ width: `${Math.min(FULL_BAR, Math.max(0, d.coveredPercent))}%` }} />
                  </div>
                </div>
              )}

              {!d.coversWholeMonth && range && d.rangeBreakEvenCents !== null && (
                <p className="text-xs text-text-2" data-testid="break-even-partial-note">
                  Del {shortDay(range.from)} al {shortDay(range.to)}
                  {d.rangeIncludesToday && range.to === d.today.date ? " (hasta hoy)" : ""}: meta del tramo{" "}
                  <span className="font-semibold tabular-nums text-foreground">{money(d.rangeBreakEvenCents, currency)}</span> (
                  {plural(d.operationalDaysInRange, "día operativo", "días operativos")} × meta diaria). Para el mes, «Mes completo».
                </p>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <Stat
                  strong
                  label={`Punto de equilibrio de ${monthLabel(d.month)}`}
                  value={money(d.monthlyBreakEvenCents, currency)}
                  hint={`${d.usingPreviousMonthFixedExpenses ? `Referencia: fijos de ${monthLabel(d.fixedExpenses.month)}` : "Fijos del mes"} ${money(d.fixedExpensesMonthCents, currency)} ÷ margen ${Math.round(d.contributionMargin * 100)} %`}
                />
                <Stat
                  label="Meta diaria mínima"
                  value={money(d.dailyBreakEvenCents, currency)}
                  hint={
                    d.dailyVisitsNeeded !== null
                      ? `≈ ${plural(d.dailyVisitsNeeded, "atención", "atenciones")} al día · ${plural(d.operationalDaysInMonth, "día operativo", "días operativos")} en el mes`
                      : `${plural(d.operationalDaysInMonth, "día operativo", "días operativos")} en el mes`
                  }
                />
                <Stat
                  label="Ritmo actual por día"
                  value={d.currentDailyPaceCents === null ? "—" : money(d.currentDailyPaceCents, currency)}
                  hint={
                    d.currentDailyPaceCents === null
                      ? "aún no pasa ningún día operativo del periodo"
                      : d.currentDailyPaceCents >= d.dailyBreakEvenCents
                        ? "al día o por encima de la meta"
                        : `${money(d.dailyBreakEvenCents - d.currentDailyPaceCents, currency)} por debajo de la meta`
                  }
                />
              </div>

              {d.operatingExpenses.withVariablesMonthlyCents !== null && (
                <p className="text-sm text-text-2" data-testid="break-even-with-variables">
                  Con variables del mes ({money(d.operatingExpenses.month.variableCents, currency)}):{" "}
                  <span className="font-semibold tabular-nums text-foreground">
                    {money(d.operatingExpenses.withVariablesMonthlyCents, currency)}
                  </span>{" "}
                  <span className="text-text-3">· solo referencia, la meta no cambia</span>
                </p>
              )}
            </>
          )}

          {(d.state === "ok" || d.state === "invalid_margin") && d.rangeIncludesToday && d.today.closed && (
            <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
              Hoy es un día cerrado según tu horario: no cuenta para la meta diaria.
            </p>
          )}

          {d.state !== "invalid_margin" && <ExpensesRelation data={d} currency={currency} />}
          {(d.state === "ok" || d.state === "invalid_margin") && <FixedExpensesOrigin data={d} currency={currency} />}
          {d.state === "ok" && d.operationalDaysSource !== "schedule" && (
            <p className="text-xs text-text-3">
              {d.operationalDaysSource === "sales"
                ? "Días operativos deducidos de tus ventas de los últimos 60 días: configura tu horario en Ajustes → Agenda para afinarlo."
                : "Días operativos supuestos de lunes a sábado: configura tu horario en Ajustes → Agenda para afinarlo."}
            </p>
          )}
          {d.state === "ok" && d.commissionRateSource !== "period" && d.commissionRateSource !== "recent" && d.commissionRate === 0 && (
            <p className="text-xs text-text-3">Sin comisiones registradas todavía: el margen se calcula sin ellas.</p>
          )}
        </div>
      )}
    </Section>
  );
}
