import { and, desc, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  DEFAULT_OPERATIONAL_WEEKDAYS,
  FIXED_EXPENSE_LINES_LIMIT,
  RECENT_DAYS,
  SALES_WEEKDAYS_DAYS,
  computeBreakEven,
  expensesSplit,
  monthBounds,
  pickAvgTicket,
  pickCommissionRate,
  previousMonthStart,
  weekdaysFromWeeklyHours,
  type BreakEvenDto,
  type ExpensesSplit,
  type FixedExpenseLine,
  type FixedExpensesSource,
  type OperationalDaysSource,
  type SalesTotals,
} from "@/lib/salon/break-even";
import { projectMonth } from "@/lib/salon/recurrence";
import { addDaysISO, dayIsoInTz } from "@/lib/time/slots";
import { resolvePeriod, type ResolvedPeriod } from "@/server/analytics/period";
import { agendaEnabled } from "@/server/agenda/flag";
import { countEndedBefore, loadProjectableRules } from "@/server/business/expense-recurrence";
import { tzLiteral } from "@/server/business/financial-funnel";

/**
 * Panel — Punto de Equilibrio: las consultas. Las cuentas están en `src/lib/salon/break-even.ts`.
 *
 * Es del NEGOCIO ENTERO: no usa los filtros de profesional ni de servicio (igual que los gastos
 * operativos, que no se reparten). Toda consulta pasa por `scoped()`.
 */

/** Ventas del NEGOCIO (sin filtros) entre dos instantes: ingresos, comisiones y cuántas. */
async function salesTotals(organizationId: string, start: Date, end: Date): Promise<SalesTotals> {
  const sale = schema.serviceSale;
  const [row] = await getDb()
    .select({
      revenue: sql<number>`coalesce(sum(${sale.amountCents}), 0)::float8`,
      commissions: sql<number>`coalesce(sum(${sale.staffCommissionCents}), 0)::float8`,
      count: sql<number>`count(*)::int`,
    })
    .from(sale)
    .where(scoped(sale.organizationId, organizationId, gte(sale.createdAt, start), lt(sale.createdAt, end)));
  return { revenueCents: row?.revenue ?? 0, commissionsCents: row?.commissions ?? 0, count: row?.count ?? 0 };
}

/**
 * Los gastos FIJOS de un mes calendario (por el día del gasto en la zona del negocio): total, cuántos hay (y cuántos
 * vienen de una repetición) y los más grandes (hasta `FIXED_EXPENSE_LINES_LIMIT`) para mostrar de dónde sale la
 * cuenta. Con `manualOnly` se ignoran los que vienen de una repetición (para la referencia del mes anterior: lo
 * recurrente se rige por su vigencia, no se arrastra).
 */
export async function fixedExpensesOfMonth(
  organizationId: string,
  monthFrom: string,
  timezone: string,
  options: { manualOnly?: boolean } = {}
): Promise<{ cents: number; rows: number; recurringRows: number; lines: FixedExpenseLine[] }> {
  const { from, to } = monthBounds(monthFrom);
  const p = resolvePeriod({ from, to, timezone });
  const e = schema.expenseItem;
  const r = schema.expenseRecurrenceRun;
  const where = scoped(
    e.organizationId,
    organizationId,
    eq(e.isFixed, true),
    gte(e.expenseDate, p.start),
    lt(e.expenseDate, p.end),
    options.manualOnly ? isNull(r.recurrenceId) : undefined
  );
  const joinOn = and(eq(r.expenseId, e.id), eq(r.organizationId, e.organizationId));
  const db = getDb();
  const [[row], lines] = await Promise.all([
    db
      .select({
        total: sql<number>`coalesce(sum(${e.totalPriceCents}), 0)::float8`,
        rows: sql<number>`count(*)::int`,
        recurring: sql<number>`(count(*) filter (where ${r.recurrenceId} is not null))::int`,
      })
      .from(e)
      .leftJoin(r, joinOn)
      .where(where),
    db
      .select({ id: e.id, name: e.name, amount: e.totalPriceCents, at: e.expenseDate, recurring: sql<boolean>`${r.recurrenceId} is not null` })
      .from(e)
      .leftJoin(r, joinOn)
      .where(where)
      .orderBy(desc(e.totalPriceCents), desc(e.expenseDate), e.id)
      .limit(FIXED_EXPENSE_LINES_LIMIT),
  ]);
  return {
    cents: row?.total ?? 0,
    rows: row?.rows ?? 0,
    recurringRows: row?.recurring ?? 0,
    lines: lines.map((l) => ({
      id: l.id,
      name: l.name,
      amountCents: l.amount,
      date: dayIsoInTz(l.at, timezone),
      recurring: l.recurring,
    })),
  };
}

/**
 * Gastos REGISTRADOS entre dos instantes (por el día del gasto, como Gastos y la tarjeta «Gastos operativos»),
 * partidos en fijos y variables. Solo filas: nada proyectado ni de referencia.
 */
async function expensesSplitBetween(organizationId: string, start: Date, end: Date): Promise<ExpensesSplit> {
  const e = schema.expenseItem;
  const [row] = await getDb()
    .select({
      fixed: sql<number>`coalesce(sum(${e.totalPriceCents}) filter (where ${e.isFixed}), 0)::float8`,
      variable: sql<number>`coalesce(sum(${e.totalPriceCents}) filter (where not ${e.isFixed}), 0)::float8`,
      variableCount: sql<number>`(count(*) filter (where not ${e.isFixed}))::int`,
    })
    .from(e)
    .where(scoped(e.organizationId, organizationId, gte(e.expenseDate, start), lt(e.expenseDate, end)));
  return expensesSplit(row?.fixed ?? 0, row?.variable ?? 0, row?.variableCount ?? 0);
}

/** Porcentajes de comisión configurados en profesionales activos y servicios (la última red de seguridad de la tasa). */
async function configuredCommissionPercentages(organizationId: string): Promise<number[]> {
  const db = getDb();
  const st = schema.staff;
  const sv = schema.service;
  const [staffRows, serviceRows] = await Promise.all([
    db
      .select({ pct: st.globalCommissionPercentage })
      .from(st)
      .where(scoped(st.organizationId, organizationId, eq(st.active, true), isNotNull(st.globalCommissionPercentage))),
    db
      .select({ pct: sv.defaultCommissionPercentage })
      .from(sv)
      .where(scoped(sv.organizationId, organizationId, eq(sv.active, true), isNotNull(sv.defaultCommissionPercentage))),
  ]);
  return [...staffRows.map((r) => r.pct), ...serviceRows.map((r) => r.pct)].filter((p): p is number => p !== null);
}

/**
 * Los días de la semana (0 = lunes) en que el negocio abre. Con la agenda encendida y un horario con
 * algún día, ese horario. Si no, los días que tuvieron ventas en los últimos 60 días; si tampoco hay
 * ventas (cuenta nueva), lunes a sábado.
 */
async function operationalWeekdays(
  organizationId: string,
  timezone: string,
  today: string
): Promise<{ weekdays: number[]; source: OperationalDaysSource }> {
  const db = getDb();
  if (agendaEnabled()) {
    const [row] = await db
      .select({ hours: schema.calendarSettings.weeklyHours })
      .from(schema.calendarSettings)
      .where(scoped(schema.calendarSettings.organizationId, organizationId))
      .limit(1);
    const fromSchedule = weekdaysFromWeeklyHours(row?.hours);
    if (fromSchedule.length > 0) return { weekdays: fromSchedule, source: "schedule" };
  }

  const sale = schema.serviceSale;
  const window = resolvePeriod({ from: addDaysISO(today, -(SALES_WEEKDAYS_DAYS - 1)), to: today, timezone });
  const tz = tzLiteral(timezone);
  const rows = await db
    .selectDistinct({ dow: sql<number>`extract(isodow from (${sale.createdAt} at time zone 'UTC') at time zone ${tz})::int` })
    .from(sale)
    .where(scoped(sale.organizationId, organizationId, gte(sale.createdAt, window.start), lt(sale.createdAt, window.end)));
  const fromSales = rows.map((r) => r.dow - 1).sort((a, b) => a - b);
  if (fromSales.length > 0) return { weekdays: fromSales, source: "sales" };
  return { weekdays: [...DEFAULT_OPERATIONAL_WEEKDAYS], source: "default" };
}

/** El bloque de Punto de Equilibrio del Panel para el rango consultado. */
export async function getBreakEven(organizationId: string, period: ResolvedPeriod, today: string): Promise<BreakEvenDto> {
  const { from, to } = period.dto;
  const monthFrom = monthBounds(to).from;
  const recentWindow = resolvePeriod({ from: addDaysISO(to, -(RECENT_DAYS - 1)), to, timezone: period.timezone });

  const currentMonth = today.slice(0, 7);
  const wholeMonth = resolvePeriod({ from: monthFrom, to: monthBounds(to).to, timezone: period.timezone });
  // La tasa de comisión sale del MES entero (no del rango), así la meta no se mueve al cambiar de filtro.
  const [currentFixed, periodTotals, monthTotals, recentTotals, configured, days, rules, ended, monthExpenses, rangeExpenses] = await Promise.all([
    fixedExpensesOfMonth(organizationId, monthFrom, period.timezone),
    salesTotals(organizationId, period.start, period.end),
    salesTotals(organizationId, wholeMonth.start, wholeMonth.end),
    salesTotals(organizationId, recentWindow.start, recentWindow.end),
    configuredCommissionPercentages(organizationId),
    operationalWeekdays(organizationId, period.timezone, today),
    // Meses futuros: las repeticiones vigentes se proyectan (no se crean filas).
    monthFrom.slice(0, 7) > currentMonth ? loadProjectableRules(organizationId, monthFrom.slice(0, 7)) : Promise.resolve([]),
    countEndedBefore(organizationId, monthFrom.slice(0, 7)),
    // Fijos y variables registrados: del mes entero y del rango (lo que suma «Gastos operativos»).
    expensesSplitBetween(organizationId, wholeMonth.start, wholeMonth.end),
    expensesSplitBetween(organizationId, period.start, period.end),
  ]);

  let fixed: { cents: number; rows: number; recurringRows: number; lines: FixedExpenseLine[] } = currentFixed;
  let source: FixedExpensesSource = "month";
  if (monthFrom.slice(0, 7) > currentMonth) {
    // Mes futuro: lo que ya se cargó a mano + lo que aportan las repeticiones que rigen ese mes.
    const projected = projectMonth(rules, monthFrom.slice(0, 7));
    if (projected.length > 0) {
      const lines = [
        ...currentFixed.lines,
        ...projected.map((p) => ({ id: p.id, name: p.name, amountCents: p.amountCents, date: p.date, recurring: true, projected: true })),
      ]
        .sort((a, b) => b.amountCents - a.amountCents || a.id.localeCompare(b.id))
        .slice(0, FIXED_EXPENSE_LINES_LIMIT);
      fixed = {
        cents: currentFixed.cents + projected.reduce((n, p) => n + p.amountCents, 0),
        rows: currentFixed.rows + projected.length,
        recurringRows: currentFixed.recurringRows + projected.length,
        lines,
      };
      source = "projection";
    }
  } else if (currentFixed.rows === 0) {
    // Sin gastos fijos este mes, se toman los MANUALES del mes pasado como referencia (y se avisa). Lo que viene de una
    // repetición no se arrastra: si sigue vigente ya tiene su gasto este mes; si terminó, no cuenta.
    const previous = await fixedExpensesOfMonth(organizationId, previousMonthStart(monthFrom), period.timezone, { manualOnly: true });
    if (previous.rows > 0) {
      fixed = previous;
      source = "reference";
    }
  }

  // Mes en curso con fijos cargados: ¿son muy pocos frente a los manuales del mes pasado? Solo informa; la base no cambia.
  let previousManualFixed: { cents: number; count: number } | null = null;
  if (source === "month" && monthFrom.slice(0, 7) === currentMonth && currentFixed.rows > 0) {
    const previous = await fixedExpensesOfMonth(organizationId, previousMonthStart(monthFrom), period.timezone, { manualOnly: true });
    previousManualFixed = { cents: previous.cents, count: previous.rows };
  }

  const rate = pickCommissionRate({ period: monthTotals, recent: recentTotals, configuredPercentages: configured });
  return computeBreakEven({
    from,
    to,
    today,
    weekdays: days.weekdays,
    weekdaysSource: days.source,
    fixedExpensesMonthCents: fixed.cents,
    usingPreviousMonthFixedExpenses: source === "reference",
    previousManualFixed,
    fixedSource: source,
    endedRecurrences: ended,
    fixedExpenseLines: {
      lines: fixed.lines,
      count: fixed.rows,
      recurringCount: fixed.recurringRows,
      manualCount: fixed.rows - fixed.recurringRows,
    },
    commissionRate: rate.rate,
    commissionRateSource: rate.source,
    avgTicketCents: pickAvgTicket(periodTotals, recentTotals),
    revenueCents: periodTotals.revenueCents,
    operatingExpenses: { month: monthExpenses, range: rangeExpenses },
  });
}
