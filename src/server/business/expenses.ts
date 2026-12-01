import { and, desc, eq, gte, inArray, lt, notExists, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { monthBounds, previousMonthStart } from "@/lib/salon/break-even";
import { isActiveInMonth, type DeletedExpenseRecurrence } from "@/lib/salon/recurrence";
import {
  buildExpenseSummary,
  carryOverDate,
  type CarryOverPreviewDto,
  type CopyFixedInput,
  expenseItemInputSchema,
  EXPENSE_MEASURE_UNITS,
  type ExpenseItemDto,
  type ExpenseMeasureUnit,
  type ExpensePresentation,
  type ExpenseItemInput,
  type ExpensesReportDto,
} from "@/lib/salon/expenses";
import { dayIsoInTz, todayInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { businessTimezone, resolvePeriod, type ResolvedPeriod } from "@/server/analytics/period";
import { findExpenseRecurrence, forgetMaterialized, startRecurrence, syncRecurringEdit } from "@/server/business/expense-recurrence";
import { SalonError } from "@/server/business/http";
import { getSalesReport } from "@/server/business/sales-service";

/**
 * Módulo SALON — egresos y gastos operativos (solo dueño/administrador).
 *
 * Toda consulta pasa por `scoped()`: una organización nunca ve ni toca los gastos
 * de otra. Un gasto es fijo (alquiler, luz) o variable (insumos).
 *
 * El día de un gasto se guarda al mediodía del negocio (igual que el de una
 * venta): visto desde otra zona sigue siendo el mismo día.
 */

const item = schema.expenseItem;
const hidden = schema.expenseNameHidden;
const runT = schema.expenseRecurrenceRun;
const recurrenceT = schema.expenseRecurrence;

/** Llave de comparación de un nombre: sin espacios sobrantes ni mayúsculas. */
function nameKey(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Cuántos gastos se pintan en la tabla; los totales cuentan todos. */
const REPORT_ROW_LIMIT = 500;

/* -------------------------------- gastos --------------------------------- */

async function expenseInstant(organizationId: string, day: string): Promise<Date> {
  const tz = await businessTimezone(organizationId);
  const at = zonedWallClockToUtc(day, "12:00", tz);
  if (!at) throw new SalonError("invalid_date", 422, "Fecha no válida");
  return at;
}

function toPresentation(v: string | null): ExpensePresentation | null {
  return v === "units" || v === "package" || v === "measure" || v === "service" ? v : null;
}

function toMeasureUnit(v: string | null): ExpenseMeasureUnit | null {
  return (EXPENSE_MEASURE_UNITS as readonly string[]).includes(v ?? "") ? (v as ExpenseMeasureUnit) : null;
}

/** El detalle de la compra (paquetes, unidades por paquete, unidad); un gasto fijo no lo lleva. */
function purchaseDetail(input: ExpenseItemInput) {
  // Normaliza con el mismo esquema de la API: cada presentación conserva solo lo suyo
  // (paquete → unidades por paquete, volumen/peso → su unidad) y un gasto fijo no lleva
  // detalle. Es idempotente sobre un cuerpo ya validado.
  const { quantity, presentation, unitsPerPackage, measureUnit } = expenseItemInputSchema.parse(input);
  return { quantity, presentation, unitsPerPackage, measureUnit };
}

/**
 * Registrar un gasto. Es un egreso financiero y nada más: el insumo / variable también,
 * por su precio total (la cantidad es solo de referencia). No hay almacén ni stock.
 */
export async function createExpense(
  organizationId: string,
  input: ExpenseItemInput,
  /** Solo se inyecta en pruebas: «hoy» del negocio. */
  today?: string
): Promise<{ id: string; recurrenceId?: string; generated?: number }> {
  const isFixed = input.isFixed ?? false;
  const id = newId("expenseItem");
  const expenseDate = await expenseInstant(organizationId, input.expenseDate);
  const repeat = expenseItemInputSchema.parse(input).repeat;
  const repeating = repeat !== null && repeat.mode !== "none" && isFixed;
  const tz = await businessTimezone(organizationId);
  const db = getDb();
  let recurrence: { recurrenceId: string; created: number } | null = null;
  await db.transaction(async (tx) => {
    await tx.insert(item).values({
      id,
      organizationId,
      isFixed,
      name: input.name,
      ...purchaseDetail(input),
      totalPriceCents: input.totalPriceCents,
      notes: input.notes ?? null,
      expenseDate,
    });
    await unhideName(tx, organizationId, isFixed, input.name);
    // Un gasto fijo que se repite: este es el primer mes de la plantilla y se generan los que falten hasta hoy.
    if (repeating) {
      recurrence = await startRecurrence(tx, {
        organizationId,
        tz,
        today: today ?? todayInTz(new Date(), tz),
        expense: {
          id,
          name: input.name.replace(/\s+/g, " ").trim(),
          totalPriceCents: input.totalPriceCents,
          notes: input.notes ?? null,
          date: input.expenseDate,
        },
        repeat,
      });
    }
  });
  forgetMaterialized(organizationId);
  const made = recurrence as { recurrenceId: string; created: number } | null;
  return made ? { id, recurrenceId: made.recurrenceId, generated: made.created } : { id };
}

export async function updateExpense(
  organizationId: string,
  id: string,
  input: ExpenseItemInput,
  /** Solo se inyecta en pruebas: «hoy» del negocio. */
  today?: string
): Promise<void> {
  const isFixed = input.isFixed ?? false;
  const expenseDate = await expenseInstant(organizationId, input.expenseDate);
  const tz = await businessTimezone(organizationId);
  const currentMonth = (today ?? todayInTz(new Date(), tz)).slice(0, 7);
  await getDb().transaction(async (tx) => {
    // Un gasto que viene de una repetición: sigue fijo, no cambia de mes y, si se pide, actualiza la plantilla.
    await syncRecurringEdit(
      tx,
      organizationId,
      id,
      {
        name: input.name.replace(/\s+/g, " ").trim(),
        totalPriceCents: input.totalPriceCents,
        notes: input.notes ?? null,
        isFixed,
        expenseDate: input.expenseDate,
        applyToFollowing: input.applyToFollowing === true,
      },
      currentMonth
    );
    const rows = await tx
      .update(item)
      .set({
        isFixed,
        name: input.name,
        ...purchaseDetail(input),
        totalPriceCents: input.totalPriceCents,
        notes: input.notes ?? null,
        expenseDate,
      })
      .where(scoped(item.organizationId, organizationId, eq(item.id, id)))
      .returning({ id: item.id });
    if (rows.length === 0) throw new SalonError("not_found", 404, "El gasto no existe");
    await unhideName(tx, organizationId, isFixed, input.name);
  });
}

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Usar un nombre otra vez lo devuelve a las sugerencias (si se había ocultado). */
async function unhideName(tx: Tx, organizationId: string, isFixed: boolean, name: string): Promise<void> {
  await tx
    .delete(hidden)
    .where(
      scoped(
        hidden.organizationId,
        organizationId,
        eq(hidden.isFixed, isFixed),
        eq(hidden.nameKey, nameKey(name))
      )
    );
}

/**
 * Borra un gasto. Si venía de una repetición, devuelve cuál es y si todavía crea gastos (el mes siguiente se crearía de
 * nuevo), para que la pantalla ofrezca detenerla o eliminarla. El mes del gasto borrado NO se regenera.
 */
export async function deleteExpense(
  organizationId: string,
  id: string,
  /** Solo se inyecta en pruebas: «hoy» del negocio. */
  today?: string
): Promise<{ recurrence: DeletedExpenseRecurrence | null }> {
  const tz = await businessTimezone(organizationId);
  const currentMonth = (today ?? todayInTz(new Date(), tz)).slice(0, 7);
  return getDb().transaction(async (tx) => {
    const recurrence = await findExpenseRecurrence(tx, organizationId, id, currentMonth);
    const rows = await tx
      .delete(item)
      .where(scoped(item.organizationId, organizationId, eq(item.id, id)))
      .returning({ id: item.id });
    if (rows.length === 0) throw new SalonError("not_found", 404, "El gasto no existe");
    return { recurrence };
  });
}

function kindTotal(rows: { isFixed: boolean; count: number; totalCents: number }[], fixed: boolean) {
  const r = rows.find((x) => x.isFixed === fixed);
  return { count: r?.count ?? 0, totalCents: r?.totalCents ?? 0 };
}

/* -------------------------------- reporte -------------------------------- */

/**
 * Los gastos de un periodo y el comparativo contra lo que entró:
 * ganancia neta = ingresos − comisiones − gastos. Los ingresos y las
 * comisiones salen del MISMO reporte de Caja (sin filas), así los números de las
 * dos pantallas siempre coinciden. Los filtros (`kind`) acotan
 * la tabla; el resumen es siempre el de todo el periodo.
 */
export async function getExpensesReport(
  organizationId: string,
  period: ResolvedPeriod,
  filters: { kind?: "fixed" | "variable" | null } = {},
  /** Solo se inyecta en pruebas: «hoy» del negocio. */
  today?: string
): Promise<ExpensesReportDto> {
  const db = getDb();
  const inRange = scoped(
    item.organizationId,
    organizationId,
    gte(item.expenseDate, period.start),
    lt(item.expenseDate, period.end)
  );
  const tz = period.timezone;
  const currentMonth = (today ?? todayInTz(new Date(), tz)).slice(0, 7);

  const [sales, rows, totals, byKindRows] = await Promise.all([
    getSalesReport(organizationId, period, null, false),
    db
      .select({
        id: item.id,
        isFixed: item.isFixed,
        name: item.name,
        quantity: item.quantity,
        presentation: item.presentation,
        unitsPerPackage: item.unitsPerPackage,
        measureUnit: item.measureUnit,
        totalPriceCents: item.totalPriceCents,
        notes: item.notes,
        expenseDate: item.expenseDate,
        recurrenceId: recurrenceT.id,
        recurrenceEnd: recurrenceT.endMonth,
      })
      .from(item)
      .leftJoin(runT, and(eq(runT.expenseId, item.id), eq(runT.organizationId, item.organizationId)))
      .leftJoin(recurrenceT, and(eq(recurrenceT.id, runT.recurrenceId), eq(recurrenceT.organizationId, runT.organizationId)))
      .where(
        and(
          inRange,
          filters.kind ? eq(item.isFixed, filters.kind === "fixed") : undefined
        )
      )
      .orderBy(desc(item.expenseDate), desc(item.createdAt))
      .limit(REPORT_ROW_LIMIT + 1),
    db
      .select({ total: sql<number>`coalesce(sum(${item.totalPriceCents}), 0)::int` })
      .from(item)
      .where(inRange),
    db
      .select({
        isFixed: item.isFixed,
        count: sql<number>`count(*)::int`,
        totalCents: sql<number>`coalesce(sum(${item.totalPriceCents}), 0)::int`,
      })
      .from(item)
      .where(inRange)
      .groupBy(item.isFixed),
  ]);

  const truncated = rows.length > REPORT_ROW_LIMIT;
  return {
    teamInUse: sales.teamInUse,
    period: {
      from: period.dto.from,
      to: period.dto.to,
      timezone: tz,
      days: period.dto.days,
    },
    summary: buildExpenseSummary({
      revenueCents: sales.totals.revenueCents,
      commissionsCents: sales.totals.commissionsCents,
      expensesCents: totals[0]?.total ?? 0,
      byKind: {
        fixed: kindTotal(byKindRows, true),
        variable: kindTotal(byKindRows, false),
      },
    }),
    items: rows.slice(0, REPORT_ROW_LIMIT).map(
      (r): ExpenseItemDto => ({
        id: r.id,
        isFixed: r.isFixed,
        name: r.name,
        quantity: r.quantity,
        presentation: toPresentation(r.presentation),
        unitsPerPackage: r.unitsPerPackage,
        measureUnit: toMeasureUnit(r.measureUnit),
        totalPriceCents: r.totalPriceCents,
        notes: r.notes,
        expenseDate: dayIsoInTz(r.expenseDate, tz),
        recurrence: r.recurrenceId
          ? {
              id: r.recurrenceId,
              endMonth: r.recurrenceEnd,
              canStop: r.recurrenceEnd === null || r.recurrenceEnd > currentMonth,
              ending: r.recurrenceEnd === currentMonth,
            }
          : null,
      })
    ),
    truncated,
  };
}

/**
 * Nombres que el negocio ya usó en sus gastos del mismo tipo (fijo o variable), para
 * autocompletar y no duplicarlos con otra ortografía. Uno por nombre (sin distinguir
 * mayúsculas), del más reciente al más antiguo.
 */
export async function listExpenseNames(
  organizationId: string,
  kind: "fixed" | "variable"
): Promise<{ name: string; unitsPerPackage: number | null; lastTotalCents: number }[]> {
  const rows = await getDb()
    .select({
      name: sql<string>`(array_agg(${item.name} order by ${item.createdAt} desc))[1]`,
      // Las unidades por paquete de la última compra en «Paquete / Caja», para autocompletar.
      unitsPerPackage: sql<
        number | null
      >`(array_agg(${item.unitsPerPackage} order by ${item.createdAt} desc) filter (where ${item.presentation} = 'package' and ${item.unitsPerPackage} is not null))[1]`,
      // El monto del último gasto de ese nombre (el de la fecha más reciente), para precargarlo en los fijos.
      lastTotalCents: sql<number>`(array_agg(${item.totalPriceCents} order by ${item.expenseDate} desc, ${item.createdAt} desc))[1]`,
    })
    .from(item)
    .where(
      scoped(
        item.organizationId,
        organizationId,
        eq(item.isFixed, kind === "fixed"),
        // Sin los nombres que el negocio ocultó de las sugerencias.
        notExists(
          getDb()
            .select({ one: sql`1` })
            .from(hidden)
            .where(
              and(
                eq(hidden.organizationId, item.organizationId),
                eq(hidden.isFixed, item.isFixed),
                sql`${hidden.nameKey} = lower(${item.name})`
              )
            )
        )
      )
    )
    .groupBy(sql`lower(${item.name})`)
    .orderBy(desc(sql`max(${item.createdAt})`))
    .limit(200);
  return rows;
}

/**
 * Oculta un nombre de las sugerencias del tipo dado. No toca ningún gasto: la tabla, los
 * totales y los reportes quedan igual. Idempotente.
 */
export async function hideExpenseName(
  organizationId: string,
  kind: "fixed" | "variable",
  name: string
): Promise<void> {
  const key = nameKey(name);
  if (key.length === 0) throw new SalonError("invalid_name", 422, "Escribe el nombre a ocultar");
  await getDb()
    .insert(hidden)
    .values({ organizationId, isFixed: kind === "fixed", nameKey: key })
    .onConflictDoNothing();
}

/* --------------------------- copiar fijos del mes anterior --------------------------- */

/** El mes en curso (donde caen las copias) y el anterior (de donde salen), en la zona del negocio. */
function carryOverMonths(today: string): { target: ReturnType<typeof monthBounds>; source: ReturnType<typeof monthBounds> } {
  const target = monthBounds(today);
  return { target, source: monthBounds(previousMonthStart(target.from)) };
}

/** Los gastos fijos de un mes, por el día del gasto en la zona del negocio. */
async function fixedOfMonth(organizationId: string, month: { from: string; to: string }, timezone: string, ids?: string[]) {
  const p = resolvePeriod({ from: month.from, to: month.to, timezone });
  return getDb()
    .select({
      id: item.id,
      name: item.name,
      totalPriceCents: item.totalPriceCents,
      notes: item.notes,
      expenseDate: item.expenseDate,
      recurrenceId: recurrenceT.id,
      recurrenceStart: recurrenceT.startMonth,
      recurrenceEnd: recurrenceT.endMonth,
    })
    .from(item)
    .leftJoin(runT, and(eq(runT.expenseId, item.id), eq(runT.organizationId, item.organizationId)))
    .leftJoin(recurrenceT, and(eq(recurrenceT.id, runT.recurrenceId), eq(recurrenceT.organizationId, runT.organizationId)))
    .where(
      scoped(
        item.organizationId,
        organizationId,
        eq(item.isFixed, true),
        gte(item.expenseDate, p.start),
        lt(item.expenseDate, p.end),
        ids ? inArray(item.id, ids) : undefined
      )
    )
    .orderBy(item.name, item.expenseDate, item.id)
    .limit(200);
}

/** Las llaves de nombre de TODO lo gastado en el mes (fijo o variable), para avisar de repetidos. */
async function namesOfMonth(organizationId: string, month: { from: string; to: string }, timezone: string): Promise<Set<string>> {
  const p = resolvePeriod({ from: month.from, to: month.to, timezone });
  const rows = await getDb()
    .select({ name: item.name })
    .from(item)
    .where(scoped(item.organizationId, organizationId, gte(item.expenseDate, p.start), lt(item.expenseDate, p.end)));
  return new Set(rows.map((r) => nameKey(r.name)));
}

/** ¿Este gasto del mes anterior viene de una repetición que también crea el gasto en el mes destino? */
function createdByItself(r: { recurrenceId: string | null; recurrenceStart: string | null; recurrenceEnd: string | null }, targetMonth: string): boolean {
  return r.recurrenceId !== null && r.recurrenceStart !== null && isActiveInMonth({ startMonth: r.recurrenceStart, endMonth: r.recurrenceEnd }, targetMonth);
}

/**
 * Qué se copiaría: los gastos fijos del mes anterior con la fecha que tendrían este mes y si ya hay uno con
 * el mismo nombre en el mes en curso. No escribe nada. `today` solo se inyecta en pruebas.
 */
export async function previewFixedCarryOver(organizationId: string, today?: string): Promise<CarryOverPreviewDto> {
  const tz = await businessTimezone(organizationId);
  const { target, source } = carryOverMonths(today ?? todayInTz(new Date(), tz));
  const [rows, existing] = await Promise.all([fixedOfMonth(organizationId, source, tz), namesOfMonth(organizationId, target, tz)]);
  return {
    sourceMonth: source.from.slice(0, 7),
    targetMonth: target.from.slice(0, 7),
    items: rows.map((r) => {
      const sourceDate = dayIsoInTz(r.expenseDate, tz);
      return {
        sourceId: r.id,
        autoCreated: createdByItself(r, target.from.slice(0, 7)),
        name: r.name,
        totalPriceCents: r.totalPriceCents,
        notes: r.notes,
        sourceDate,
        newDate: carryOverDate(sourceDate, target.from),
        duplicate: existing.has(nameKey(r.name)),
      };
    }),
  };
}

/**
 * Crea, en el mes en curso, una copia de los gastos fijos del mes anterior que se eligieron, con el monto que
 * viene (editable). Solo se copian gastos FIJOS de la organización y del mes anterior; los originales no se
 * tocan y todo cae dentro del mes en curso, así que ningún total de meses anteriores cambia. Si ya hay un gasto con
 * el mismo nombre este mes, exige `confirmDuplicates` (409 `duplicate_name`). Todo o nada, y serializado por
 * negocio para que un doble clic no duplique. `today` solo se inyecta en pruebas.
 */
export async function copyFixedExpenses(
  organizationId: string,
  input: CopyFixedInput,
  today?: string
): Promise<{ created: number; ids: string[] }> {
  const tz = await businessTimezone(organizationId);
  const { target, source } = carryOverMonths(today ?? todayInTz(new Date(), tz));
  const amounts = new Map<string, number>();
  for (const i of input.items) if (!amounts.has(i.sourceId)) amounts.set(i.sourceId, i.totalPriceCents);
  const ids = [...amounts.keys()];

  return getDb().transaction(async (tx) => {
    // Un solo copiado a la vez por negocio: la revisión de repetidos y la inserción no se pisan.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`expense-copy:${organizationId}`}))`);
    const rows = await fixedOfMonth(organizationId, source, tz, ids);
    if (rows.length !== ids.length) {
      throw new SalonError("not_found", 404, "Alguno de los gastos ya no está entre los fijos del mes anterior. Vuelve a abrir la lista.");
    }
    // Lo que viene de una repetición vigente se crea solo: copiarlo lo duplicaría.
    const auto = rows.filter((r) => createdByItself(r, target.from.slice(0, 7))).map((r) => r.name);
    if (auto.length > 0) {
      throw new SalonError(
        "auto_created",
        409,
        `${[...new Set(auto)].join(", ")} se crea${auto.length > 1 ? "n" : ""} sola${auto.length > 1 ? "s" : ""} cada mes (es una repetición): no hace falta copiar${auto.length > 1 ? "las" : "la"}.`
      );
    }
    const existing = await namesOfMonth(organizationId, target, tz);
    const repeated = rows.filter((r) => existing.has(nameKey(r.name))).map((r) => r.name);
    if (repeated.length > 0 && !input.confirmDuplicates) {
      throw new SalonError(
        "duplicate_name",
        409,
        `Este mes ya hay un gasto con el mismo nombre: ${[...new Set(repeated)].join(", ")}. Confirma para copiarlos de todos modos.`
      );
    }

    const created: string[] = [];
    for (const r of rows) {
      const newDate = carryOverDate(dayIsoInTz(r.expenseDate, tz), target.from);
      const parsed = expenseItemInputSchema.safeParse({
        isFixed: true,
        name: r.name,
        totalPriceCents: amounts.get(r.id),
        expenseDate: newDate,
        notes: r.notes,
      });
      if (!parsed.success) {
        throw new SalonError("invalid_expense", 422, `${r.name}: ${parsed.error.issues[0]?.message ?? "gasto no válido"}`);
      }
      const at = zonedWallClockToUtc(newDate, "12:00", tz);
      if (!at) throw new SalonError("invalid_date", 422, "Fecha no válida");
      const id = newId("expenseItem");
      await tx.insert(item).values({
        id,
        organizationId,
        isFixed: true,
        name: parsed.data.name,
        ...purchaseDetail(parsed.data),
        totalPriceCents: parsed.data.totalPriceCents,
        notes: parsed.data.notes ?? null,
        expenseDate: at,
      });
      await unhideName(tx, organizationId, true, parsed.data.name);
      created.push(id);
    }
    return { created: created.length, ids: created };
  });
}
