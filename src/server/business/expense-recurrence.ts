import { and, count, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { expenseNameKey } from "@/lib/salon/expenses";
import {
  addMonths,
  dateInMonth,
  dueMonths,
  recurrenceStatus,
  resolveRepeat,
  stopPlan,
  type ProjectedRule,
  type RecurrenceDto,
  type RecurrenceStatus,
  type RepeatInput,
} from "@/lib/salon/recurrence";
import { dayIsoInTz, todayInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { SalonError } from "@/server/business/http";

/**
 * Gastos fijos recurrentes (solo FIJOS). La plantilla (`expense_recurrence`) guarda la regla; cada mes vigente hasta el
 * mes en curso se materializa como un `expense_item` NORMAL, así Gastos, Panel, Resultados y Caja lo leen sin
 * cambios. Reglas que lo hacen seguro:
 *
 * - Idempotente: el registro `(recurrence_id, period)` se reclama ANTES de insertar el gasto (clave primaria), de modo
 *   que dos barridos a la vez no duplican. Si se borra un gasto generado, el registro se queda y ese mes no se regenera.
 * - Nunca se crean meses futuros (esos solo se proyectan para el punto de equilibrio).
 * - `created_at` de lo generado = su fecha de gasto (mediodía del negocio): los turnos de Caja filtran por
 *   `created_at`, y así lo generado no cae en el turno abierto de hoy salvo que su día sea hoy.
 * - Detener solo fija el fin de la plantilla: no toca ninguna fila ya creada.
 */

type Db = ReturnType<typeof getDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const rec = schema.expenseRecurrence;
const run = schema.expenseRecurrenceRun;
const item = schema.expenseItem;
const hidden = schema.expenseNameHidden;

type RuleRow = {
  id: string;
  organizationId: string;
  name: string;
  totalPriceCents: number;
  notes: string | null;
  dayOfMonth: number;
  startMonth: string;
  endMonth: string | null;
};

function noonOf(date: string, tz: string): Date {
  const at = zonedWallClockToUtc(date, "12:00", tz);
  if (!at) throw new SalonError("invalid_date", 422, "Fecha no válida");
  return at;
}

/**
 * Crea el gasto de UN mes de una plantilla, si ese mes aún no estaba registrado. `true` si lo creó.
 * El registro del mes se reclama primero: si otro proceso ya lo tenía, no se hace nada.
 */
async function materializeMonth(tx: Tx, rule: RuleRow, period: string, tz: string): Promise<boolean> {
  const claimed = await tx
    .insert(run)
    .values({ organizationId: rule.organizationId, recurrenceId: rule.id, period })
    .onConflictDoNothing()
    .returning({ period: run.period });
  if (claimed.length === 0) return false;
  const at = noonOf(dateInMonth(period, rule.dayOfMonth), tz);
  const id = newId("expenseItem");
  await tx.insert(item).values({
    id,
    organizationId: rule.organizationId,
    isFixed: true,
    name: rule.name,
    totalPriceCents: rule.totalPriceCents,
    notes: rule.notes,
    expenseDate: at,
    createdAt: at,
  });
  await tx
    .update(run)
    .set({ expenseId: id })
    .where(scoped(run.organizationId, rule.organizationId, eq(run.recurrenceId, rule.id), eq(run.period, period)));
  // Usar un nombre otra vez lo devuelve a las sugerencias (como un gasto manual).
  await tx
    .delete(hidden)
    .where(scoped(hidden.organizationId, rule.organizationId, eq(hidden.isFixed, true), eq(hidden.nameKey, expenseNameKey(rule.name))));
  return true;
}

/**
 * Convierte un gasto fijo ya registrado en el PRIMER mes de una plantilla nueva y genera los meses que faltan hasta el
 * mes en curso. Va dentro de la transacción de quien lo llama. Lanza `SalonError` si la repetición no vale.
 */
export async function startRecurrence(
  tx: Tx,
  input: {
    organizationId: string;
    tz: string;
    today: string;
    expense: { id: string; name: string; totalPriceCents: number; notes: string | null; date: string };
    repeat: RepeatInput;
  }
): Promise<{ recurrenceId: string; created: number }> {
  const { organizationId, tz, today, expense, repeat } = input;
  const currentMonth = today.slice(0, 7);
  const startMonth = expense.date.slice(0, 7);
  const resolved = resolveRepeat(repeat, startMonth, currentMonth);
  if (!resolved.ok) {
    throw new SalonError(resolved.code === "past_start" ? "past_start" : "invalid_repeat", resolved.code === "past_start" ? 409 : 422, resolved.message);
  }
  const rule: RuleRow = {
    id: newId("expenseRecurrence"),
    organizationId,
    name: expense.name,
    totalPriceCents: expense.totalPriceCents,
    notes: expense.notes,
    dayOfMonth: Number(expense.date.slice(8, 10)),
    startMonth,
    endMonth: resolved.endMonth,
  };
  await tx.insert(rec).values(rule);
  // El gasto que ya existe es el primer mes de la plantilla.
  await tx.insert(run).values({ organizationId, recurrenceId: rule.id, period: startMonth, expenseId: expense.id });
  let created = 0;
  for (const period of dueMonths(rule, currentMonth, new Set([startMonth]))) {
    if (await materializeMonth(tx, rule, period, tz)) created += 1;
  }
  return { recurrenceId: rule.id, created };
}

/** «Hacer recurrente» sobre un gasto fijo que ya existe. */
export async function makeExpenseRecurring(
  organizationId: string,
  expenseId: string,
  repeat: RepeatInput,
  today?: string
): Promise<{ recurrenceId: string; created: number }> {
  if (repeat.mode === "none") throw new SalonError("invalid_repeat", 422, "Elige cómo se repite el gasto.");
  const tz = await businessTimezone(organizationId);
  const now = today ?? todayInTz(new Date(), tz);
  const out = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(item)
      .where(scoped(item.organizationId, organizationId, eq(item.id, expenseId)))
      .for("update")
      .limit(1);
    if (!row) throw new SalonError("not_found", 404, "El gasto no existe");
    if (!row.isFixed) throw new SalonError("not_fixed", 422, "Solo los gastos fijos se pueden repetir.");
    const [already] = await tx
      .select({ id: run.recurrenceId })
      .from(run)
      .where(scoped(run.organizationId, organizationId, eq(run.expenseId, expenseId)))
      .limit(1);
    if (already) throw new SalonError("already_recurring", 409, "Este gasto ya se repite cada mes.");
    return startRecurrence(tx, {
      organizationId,
      tz,
      today: now,
      expense: {
        id: row.id,
        name: row.name,
        totalPriceCents: row.totalPriceCents,
        notes: row.notes,
        date: dayIsoInTz(row.expenseDate, tz),
      },
      repeat,
    });
  });
  forgetMaterialized(organizationId);
  return out;
}

/**
 * Detener la repetición: el fin pasa a ser el mes en curso (el de hoy ya está generado) y no se toca NINGUNA fila ya
 * creada. Una plantilla que aún no empezó no generó nada: se elimina.
 */
export async function stopRecurrence(
  organizationId: string,
  recurrenceId: string,
  today?: string
): Promise<{ result: "ended" | "deleted" | "already_ended"; endMonth: string | null }> {
  const tz = await businessTimezone(organizationId);
  const currentMonth = (today ?? todayInTz(new Date(), tz)).slice(0, 7);
  const out = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(rec)
      .where(scoped(rec.organizationId, organizationId, eq(rec.id, recurrenceId)))
      .for("update")
      .limit(1);
    if (!row) throw new SalonError("not_found", 404, "La repetición no existe");
    const plan = stopPlan(row, currentMonth);
    if (plan.action === "delete") {
      await tx.delete(rec).where(scoped(rec.organizationId, organizationId, eq(rec.id, recurrenceId)));
      return { result: "deleted" as const, endMonth: null };
    }
    if (plan.action === "noop") return { result: "already_ended" as const, endMonth: row.endMonth };
    await tx
      .update(rec)
      .set({ endMonth: plan.endMonth, stoppedAt: new Date() })
      .where(scoped(rec.organizationId, organizationId, eq(rec.id, recurrenceId)));
    return { result: "ended" as const, endMonth: plan.endMonth };
  });
  forgetMaterialized(organizationId);
  return out;
}


/** Las repeticiones del negocio, las vigentes primero. */
export async function listRecurrences(organizationId: string, today?: string): Promise<RecurrenceDto[]> {
  const tz = await businessTimezone(organizationId);
  const currentMonth = (today ?? todayInTz(new Date(), tz)).slice(0, 7);
  const rows = await getDb()
    .select({
      id: rec.id,
      name: rec.name,
      totalPriceCents: rec.totalPriceCents,
      dayOfMonth: rec.dayOfMonth,
      startMonth: rec.startMonth,
      endMonth: rec.endMonth,
      generated: count(run.expenseId),
    })
    .from(rec)
    .leftJoin(run, and(eq(run.recurrenceId, rec.id), eq(run.organizationId, rec.organizationId)))
    .where(scoped(rec.organizationId, organizationId))
    .groupBy(rec.id)
    .orderBy(rec.name, rec.id)
    .limit(200);
  const dto = rows.map((r): RecurrenceDto => ({ ...r, status: recurrenceStatus(r, currentMonth), generated: Number(r.generated) }));
  const rank: Record<RecurrenceStatus, number> = { active: 0, upcoming: 1, ended: 2 };
  return dto.sort((a, b) => rank[a.status] - rank[b.status]);
}

/** Las plantillas que aún pueden regir (sin terminar antes de `fromMonth`), para proyectar meses futuros. */
export async function loadProjectableRules(organizationId: string, fromMonth: string): Promise<ProjectedRule[]> {
  const rows = await getDb()
    .select({
      id: rec.id,
      name: rec.name,
      totalPriceCents: rec.totalPriceCents,
      dayOfMonth: rec.dayOfMonth,
      startMonth: rec.startMonth,
      endMonth: rec.endMonth,
    })
    .from(rec)
    .where(scoped(rec.organizationId, organizationId, or(isNull(rec.endMonth), gte(rec.endMonth, fromMonth))));
  return rows;
}

/** Cuántas plantillas ya terminaron antes de un mes (para decir «tus recurrentes terminaron»). */
export async function countEndedBefore(organizationId: string, month: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(rec)
    .where(scoped(rec.organizationId, organizationId, sql`${rec.endMonth} < ${month}`));
  return Number(row?.n ?? 0);
}

/* ------------------------------ materialización ------------------------------ */

/**
 * Crea los gastos que faltan de las plantillas de un negocio, hasta el mes en curso. Idempotente. `today` solo se
 * inyecta en pruebas.
 */
export async function materializeRecurrences(organizationId: string, today?: string): Promise<{ created: number }> {
  const tz = await businessTimezone(organizationId);
  const currentMonth = (today ?? todayInTz(new Date(), tz)).slice(0, 7);
  const db = getDb();
  const rules = await db
    .select()
    .from(rec)
    .where(scoped(rec.organizationId, organizationId, lte(rec.startMonth, currentMonth)));
  let created = 0;
  for (const rule of rules) {
    const done = await db
      .select({ period: run.period })
      .from(run)
      .where(scoped(run.organizationId, organizationId, eq(run.recurrenceId, rule.id)));
    const due = dueMonths(rule, currentMonth, new Set(done.map((d) => d.period)));
    if (due.length === 0) continue;
    await db.transaction(async (tx) => {
      for (const period of due) if (await materializeMonth(tx, rule, period, tz)) created += 1;
    });
  }
  return { created };
}

/** Una pasada por proceso y día por negocio: abrir Gastos o el Panel no escribe en la base cada vez. */
const lastEnsured = new Map<string, string>();

export function forgetMaterialized(organizationId?: string): void {
  if (organizationId) lastEnsured.delete(organizationId);
  else lastEnsured.clear();
}

/**
 * Asegura que el mes en curso tenga sus gastos recurrentes antes de leer Gastos o el Panel. Nunca lanza: un fallo aquí
 * no debe impedir ver la pantalla (el barrido lo reintenta).
 */
export async function ensureRecurringMaterialized(organizationId: string, today?: string): Promise<void> {
  try {
    const tz = await businessTimezone(organizationId);
    const day = today ?? todayInTz(new Date(), tz);
    if (lastEnsured.get(organizationId) === day) return;
    await materializeRecurrences(organizationId, day);
    lastEnsured.set(organizationId, day);
  } catch (err) {
    console.error(`[gastos recurrentes] no se pudieron generar los de ${organizationId}:`, err);
  }
}

/** El barrido periódico: todos los negocios con plantillas que aún rigen. Nunca lanza. */
export async function sweepExpenseRecurrences(now: Date = new Date()): Promise<{ organizations: number; created: number }> {
  const out = { organizations: 0, created: 0 };
  let orgs: string[] = [];
  try {
    // Recorre organizaciones (como los otros barridos): no es una lectura de datos de un negocio. El mes anterior al de
    // hoy en UTC cubre cualquier zona horaria.
    const floor = addMonths(now.toISOString().slice(0, 7), -1);
    const rows = await getDb()
      .selectDistinct({ id: rec.organizationId })
      .from(rec)
      .where(or(isNull(rec.endMonth), gte(rec.endMonth, floor)));
    orgs = rows.map((r) => r.id);
  } catch (err) {
    console.error("[gastos recurrentes] el barrido no pudo listar organizaciones:", err);
    return out;
  }
  for (const organizationId of orgs) {
    out.organizations += 1;
    try {
      forgetMaterialized(organizationId);
      out.created += (await materializeRecurrences(organizationId)).created;
    } catch (err) {
      console.error(`[gastos recurrentes] el barrido falló en ${organizationId}:`, err);
    }
  }
  return out;
}
