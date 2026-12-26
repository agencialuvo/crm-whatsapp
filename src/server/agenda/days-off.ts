import { and, asc, eq, gte, inArray, isNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { daysInRange, groupDaysOff, type DayOffRange } from "@/lib/agenda/days-off";
import { dayIsoInTz, todayInTz } from "@/lib/time/slots";
import { fullDayBlock } from "@/lib/time/calendar";
import { getSettings } from "@/server/agenda/settings";
import { BookingError, cancelBooking, createBlock } from "@/server/agenda/service";

/**
 * Días libres y feriados (Ajustes → Agenda). Son bloqueos de día completo, los mismos que ya respeta el motor de
 * disponibilidad: no hay un segundo mecanismo que pueda desincronizarse. Todo por `scoped()`.
 */

export type DaysOffView = {
  timezone: string;
  ranges: (DayOffRange & { staffName: string | null })[];
  /** Profesionales activos, para elegir «solo para ella/él». Vacío = el negocio no tiene equipo. */
  staff: { id: string; name: string }[];
};

/** Los días libres que vienen (hoy en adelante), juntados por rango. */
export async function listDaysOff(organizationId: string, now = new Date()): Promise<DaysOffView> {
  const db = getDb();
  const { timezone } = await getSettings(organizationId);
  const today = todayInTz(now, timezone);
  const [rows, staffRows] = await Promise.all([
    db
      .select({
        id: schema.booking.id,
        scheduledAt: schema.booking.scheduledAt,
        durationMinutes: schema.booking.durationMinutes,
        staffId: schema.booking.staffId,
        notes: schema.booking.notes,
      })
      .from(schema.booking)
      .where(
        scoped(
          schema.booking.organizationId,
          organizationId,
          and(
            eq(schema.booking.kind, "block"),
            eq(schema.booking.status, "agendada"),
            eq(schema.booking.isTest, false),
            isNull(schema.booking.busySource),
            // Un día de margen por la zona horaria; abajo se filtra por el día local exacto.
            gte(schema.booking.scheduledAt, new Date(now.getTime() - 36 * 3_600_000))
          )
        )
      )
      .orderBy(asc(schema.booking.scheduledAt))
      .limit(800),
    db
      .select({ id: schema.staff.id, name: schema.staff.name })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.active, true)))
      .orderBy(asc(schema.staff.name)),
  ]);

  const full = rows.flatMap((r) => {
    const day = dayIsoInTz(r.scheduledAt, timezone);
    // Solo los bloqueos de DÍA COMPLETO (empiezan a la medianoche del negocio y duran el día): los tramos sueltos
    // («comida con proveedor») no son días libres.
    const whole = fullDayBlock(day, timezone);
    if (!whole || Date.parse(whole.startUtc) !== r.scheduledAt.getTime() || r.durationMinutes < whole.durationMinutes) return [];
    if (day < today) return [];
    return [{ id: r.id, day, staffId: r.staffId, notes: r.notes }];
  });

  const names = new Map(staffRows.map((s) => [s.id, s.name]));
  return {
    timezone,
    ranges: groupDaysOff(full).map((g) => ({ ...g, staffName: g.staffId ? (names.get(g.staffId) ?? null) : null })),
    staff: staffRows,
  };
}

export type AddDaysOffResult = { created: number; alreadyBlocked: number; affectedSessions: number };

/** Bloquea los días del rango (todo el negocio, o `staffId`). Los que ya estaban bloqueados se cuentan, no fallan. */
export async function addDaysOff(input: {
  organizationId: string;
  from: string;
  to?: string;
  staffId?: string | null;
  notes?: string | null;
}): Promise<AddDaysOffResult> {
  const range = daysInRange(input.from, input.to);
  if (!range.ok) throw new BookingError("invalid", range.message);
  const result: AddDaysOffResult = { created: 0, alreadyBlocked: 0, affectedSessions: 0 };
  for (const day of range.days) {
    try {
      const block = await createBlock({
        organizationId: input.organizationId,
        day,
        staffId: input.staffId ?? null,
        notes: input.notes?.trim() || null,
      });
      result.created += 1;
      result.affectedSessions += block.affectedSessions;
    } catch (err) {
      if (err instanceof BookingError && err.code === "slot_taken") result.alreadyBlocked += 1;
      else throw err;
    }
  }
  return result;
}

/** Quita (cancela) los bloqueos indicados. Solo los de la organización y solo bloqueos: nunca una cita. */
export async function removeDaysOff(organizationId: string, ids: string[]): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ id: schema.booking.id })
    .from(schema.booking)
    .where(
      scoped(schema.booking.organizationId, organizationId, and(eq(schema.booking.kind, "block"), inArray(schema.booking.id, ids)))
    );
  const mine = new Set(rows.map((r) => r.id));
  let removed = 0;
  for (const id of ids) {
    if (!mine.has(id)) continue;
    await cancelBooking({ organizationId, bookingId: id });
    removed += 1;
  }
  return removed;
}
