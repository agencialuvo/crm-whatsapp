import { and, count, eq, gte, isNull, lt, lte, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { monthBounds } from "@/lib/salon/break-even";
import {
  addMonths,
  canStopRecurrence,
  conflictsWithNewRecurrence,
  dateInMonth,
  dueMonths,
  nameKey,
  recurrenceStatus,
  resolveRepeat,
  stopPlan,
  type ProjectedRule,
  type DeletedExpenseRecurrence,
  type RecurrenceDto,
  type RecurrenceStatus,
  type RepeatInput,
} from "@/lib/salon/recurrence";
import { dayIsoInTz, todayInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { businessTimezone, resolvePeriod } from "@/server/analytics/period";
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
 * Un gasto FIJO ya cargado en ese mes con el mismo nombre y que todavía no pertenece a ninguna repetición: en vez de
 * crear otro igual, la repetición lo adopta. Evita duplicar los meses que alguien ya había escrito a mano.
 */
async function findAdoptable(tx: Tx, rule: RuleRow, period: string, tz: string): Promise<string | null> {
  const { from, to } = monthBounds(`${period}-01`);
  const p = resolvePeriod({ from, to, timezone: tz });
  const rows = await tx
    .select({ id: item.id, name: item.name })
    .from(item)
    .leftJoin(run, and(eq(run.expenseId, item.id), eq(run.organizationId, item.organizationId)))
    .where(
      scoped(item.organizationId, rule.organizationId, eq(item.isFixed, true), gte(item.expenseDate, p.start), lt(item.expenseDate, p.end), isNull(run.recurrenceId))
    )
    .orderBy(item.expenseDate, item.id);
  const key = nameKey(rule.name);
  return rows.find((r) => nameKey(r.name) === key)?.id ?? null;
}

/**
 * Registra el mes de una plantilla, si aún no estaba: adopta el gasto fijo del mismo nombre que ya exista ese mes o crea
 * uno. `created` / `adopted`, o `skipped` si otro proceso ya lo tenía. El registro del mes se reclama primero.
 */
async function materializeMonth(tx: Tx, rule: RuleRow, period: string, tz: string): Promise<"created" | "adopted" | "skipped"> {
  const claimed = await tx
    .insert(run)
    .values({ organizationId: rule.organizationId, recurrenceId: rule.id, period })
    .onConflictDoNothing()
    .returning({ period: run.period });
  if (claimed.length === 0) return "skipped";
  const setExpense = (expenseId: string) =>
    tx
      .update(run)
      .set({ expenseId })
      .where(scoped(run.organizationId, rule.organizationId, eq(run.recurrenceId, rule.id), eq(run.period, period)));

  const adoptable = await findAdoptable(tx, rule, period, tz);
  if (adoptable) {
    await setExpense(adoptable);
    return "adopted";
  }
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
  await setExpense(id);
  // Usar un nombre otra vez lo devuelve a las sugerencias (como un gasto manual).
  await tx
    .delete(hidden)
    .where(scoped(hidden.organizationId, rule.organizationId, eq(hidden.isFixed, true), eq(hidden.nameKey, nameKey(rule.name))));
  return "created";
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
  // Un solo alta de repeticiones a la vez por negocio: la revisión de nombres repetidos y el insert no se pisan.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`expense-recurrence:${organizationId}`}))`);
  const existing = await tx
    .select({ name: rec.name, startMonth: rec.startMonth, endMonth: rec.endMonth })
    .from(rec)
    .where(scoped(rec.organizationId, organizationId));
  const key = nameKey(expense.name);
  const clash = existing.find((e) => nameKey(e.name) === key && conflictsWithNewRecurrence(e, startMonth));
  if (clash) {
    throw new SalonError(
      "recurrence_exists",
      409,
      `Ya hay una repetición vigente de «${clash.name}» (desde ${clash.startMonth}). Deténla o edítala antes de crear otra con el mismo nombre.`
    );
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
    if ((await materializeMonth(tx, rule, period, tz)) === "created") created += 1;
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


/**
 * Elimina la plantilla y sus registros mensuales. Los gastos YA creados no se tocan: quedan como gastos fijos normales
 * (mismas fechas, montos y totales), así que ni Caja ni los meses pasados cambian. Ya no se crean más. Sirve para una
 * repetición vigente, en su último mes o terminada.
 */
export async function deleteRecurrence(
  organizationId: string,
  recurrenceId: string
): Promise<{ deleted: true; name: string; keptExpenses: number }> {
  const out = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({ id: rec.id, name: rec.name })
      .from(rec)
      .where(scoped(rec.organizationId, organizationId, eq(rec.id, recurrenceId)))
      .for("update")
      .limit(1);
    if (!row) throw new SalonError("not_found", 404, "La repetición no existe");
    const [kept] = await tx
      .select({ n: count() })
      .from(run)
      .where(scoped(run.organizationId, organizationId, eq(run.recurrenceId, recurrenceId), sql`${run.expenseId} is not null`));
    // Los registros mensuales se van con la plantilla (ON DELETE CASCADE); `expense_item` no se toca.
    await tx.delete(rec).where(scoped(rec.organizationId, organizationId, eq(rec.id, recurrenceId)));
    return { deleted: true as const, name: row.name, keptExpenses: Number(kept?.n ?? 0) };
  });
  forgetMaterialized(organizationId);
  return out;
}

/**
 * La repetición a la que pertenece un gasto (si alguna), para avisar al borrarlo si la regla sigue activa. Va dentro de
 * la transacción que borra el gasto: después de borrarlo el vínculo ya no se puede consultar.
 */
export async function findExpenseRecurrence(
  tx: Tx,
  organizationId: string,
  expenseId: string,
  currentMonth: string
): Promise<DeletedExpenseRecurrence | null> {
  const [row] = await tx
    .select({ id: rec.id, name: rec.name, endMonth: rec.endMonth, startMonth: rec.startMonth })
    .from(run)
    .innerJoin(rec, and(eq(rec.id, run.recurrenceId), eq(rec.organizationId, run.organizationId)))
    .where(scoped(run.organizationId, organizationId, eq(run.expenseId, expenseId)))
    .limit(1);
  if (!row) return null;
  return { id: row.id, name: row.name, endMonth: row.endMonth, canStop: canStopRecurrence(row, currentMonth) };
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
  // Dos repeticiones que todavía crean gastos con el mismo nombre = se crearían dos gastos iguales cada mes.
  const live = new Map<string, number>();
  for (const r of rows) if (canStopRecurrence(r, currentMonth)) live.set(nameKey(r.name), (live.get(nameKey(r.name)) ?? 0) + 1);
  const dto = rows.map(
    (r): RecurrenceDto => ({
      ...r,
      status: recurrenceStatus(r, currentMonth),
      generated: Number(r.generated),
      duplicateName: canStopRecurrence(r, currentMonth) && (live.get(nameKey(r.name)) ?? 0) > 1,
    })
  );
  const rank: Record<RecurrenceStatus, number> = { active: 0, upcoming: 1, ending: 2, ended: 3 };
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
      for (const period of due) if ((await materializeMonth(tx, rule, period, tz)) === "created") created += 1;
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

/* ------------------------------ editar un gasto que viene de una repetición ------------------------------ */

/**
 * Reglas al editar un gasto que pertenece a una repetición (si no pertenece a ninguna, no hace nada):
 * - sigue siendo fijo;
 * - no se mueve a OTRO mes: el gasto es el de su mes en la repetición (409 `recurrence_month_change`); el día sí cambia;
 * - con `applyToFollowing`, el nombre, monto, día y notas pasan a la plantilla para los meses siguientes. No toca
 *   ningún gasto ya creado. Si la repetición ya no crea más gastos, no hay nada que actualizar.
 */
export async function syncRecurringEdit(
  tx: Tx,
  organizationId: string,
  expenseId: string,
  edit: { name: string; totalPriceCents: number; notes: string | null; isFixed: boolean; expenseDate: string; applyToFollowing: boolean },
  currentMonth: string
): Promise<{ linked: boolean; templateUpdated: boolean }> {
  const [link] = await tx
    .select({ recurrenceId: run.recurrenceId, period: run.period })
    .from(run)
    .where(scoped(run.organizationId, organizationId, eq(run.expenseId, expenseId)))
    .limit(1);
  if (!link) return { linked: false, templateUpdated: false };
  if (!edit.isFixed) {
    throw new SalonError("recurrence_not_fixed", 422, "Este gasto viene de una repetición: tiene que seguir siendo un gasto fijo.");
  }
  if (edit.expenseDate.slice(0, 7) !== link.period) {
    throw new SalonError(
      "recurrence_month_change",
      409,
      `Este gasto es el de ${link.period} de una repetición y no se puede mover a otro mes. Puedes cambiar el día dentro de ese mes, o borrarlo y registrar uno nuevo.`
    );
  }
  if (!edit.applyToFollowing) return { linked: true, templateUpdated: false };

  const [t] = await tx
    .select()
    .from(rec)
    .where(scoped(rec.organizationId, organizationId, eq(rec.id, link.recurrenceId)))
    .for("update")
    .limit(1);
  if (!t || !canStopRecurrence(t, currentMonth)) return { linked: true, templateUpdated: false };

  const key = nameKey(edit.name);
  if (key !== nameKey(t.name)) {
    const others = await tx
      .select({ id: rec.id, name: rec.name, endMonth: rec.endMonth })
      .from(rec)
      .where(scoped(rec.organizationId, organizationId));
    const clash = others.find((o) => o.id !== t.id && nameKey(o.name) === key && (o.endMonth === null || o.endMonth > currentMonth));
    if (clash) {
      throw new SalonError("recurrence_exists", 409, `Ya hay otra repetición vigente llamada «${clash.name}». Cambia el nombre o deténla antes.`);
    }
  }
  await tx
    .update(rec)
    .set({ name: edit.name, totalPriceCents: edit.totalPriceCents, notes: edit.notes, dayOfMonth: Number(edit.expenseDate.slice(8, 10)) })
    .where(scoped(rec.organizationId, organizationId, eq(rec.id, t.id)));
  return { linked: true, templateUpdated: true };
}
