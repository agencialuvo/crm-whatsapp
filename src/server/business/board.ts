import { and, asc, eq, gt, gte, inArray, lt, or } from "drizzle-orm";
import { parseStoredAnswers } from "@/lib/event-form";
import { getDb, schema } from "@/lib/db";
import { categoryColorMap, colorOfCategory } from "@/server/business/category-colors";
import { serviceNameSql } from "@/server/business/service-label-sql";
import { scoped } from "@/lib/db/tenant";
import type { BoardBooking, BoardDto, BoardSlot } from "@/lib/salon/types";
import { hhmm, wallClock } from "@/lib/time/calendar";
import {
  addDaysISO,
  AGENDA_STEP_MS,
  mergeSpans,
  overlaps,
  subtractSpans,
  timeInTz,
  todayInTz,
  weekdayKeyOf,
  zonedWallClockToUtc,
  type Span,
  type WeekdayKey,
} from "@/lib/time/slots";
import { shiftCovers, type StaffShift } from "@/lib/agenda/capacity";
import { explainSlot, openIntervals, staffEligibility } from "@/server/agenda/availability";
import { BookingError, createSessionBooking, lockAgenda } from "@/server/agenda/service";
import { getSettings } from "@/server/agenda/settings";
import { SalonError, isPgError, UNIQUE_VIOLATION } from "@/server/business/http";
import { publish } from "@/server/events/bus";
import { requestCalendarSync } from "@/server/agenda/calendar-sync/sync";

/**
 * Módulo SALON — el tablero de la agenda por sillas.
 *
 * Las filas son tramos de 30 min del horario del negocio (`boardRows`), más las
 * que hagan falta para que ninguna cita quede fuera. Encima se pone lo que el
 * motor no dibuja: cuántos profesionales atienden en cada franja (su horario y
 * días libres), qué citas la ocupan y cuántos cupos quedan.
 *
 *   cupos libres = profesionales de turno − citas que ocupan la franja
 *
 * Es la misma regla multicupo del motor (`getBusyIntervals`): una franja se
 * llena cuando las citas igualan a las sillas. Sin ningún profesional dado de
 * alta el negocio tiene una silla, igual que allí.
 */

/** 0 = domingo … 6 = sábado, como `staff_schedule.day_of_week`. */
const DAY_INDEX: Record<WeekdayKey, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

/** Un bloqueo de hasta 600 min que empezó ayer sigue ocupando la madrugada de hoy. */
const LOOKBACK_MS = 26 * 3_600_000;

const validDate = (d: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/** El turno de un profesional un día de la semana (una fila de `staff_schedule`). */
export type { StaffShift };

/** Alto de cada fila del tablero. No limita a qué hora se puede agendar. */
const ROW_MS = 30 * 60_000;

/**
 * PURA: las filas de un día. El horario abierto en tramos de 30 min (el último se recorta al cierre, así no se
 * pierde ningún resto) y, marcadas `outside`, las que hagan falta para las citas que caen fuera de ese horario.
 */
export function boardRows(
  open: readonly Span[],
  bookings: readonly Span[],
  day: Span
): { startUtc: string; endUtc: string; outside?: boolean }[] {
  const slice = (spans: readonly Span[], outside: boolean) =>
    spans.flatMap((s) => {
      const rows: { startUtc: string; endUtc: string; outside?: boolean }[] = [];
      for (let t = s.startMs; t < s.endMs; t += ROW_MS) {
        rows.push({
          startUtc: new Date(t).toISOString(),
          endUtc: new Date(Math.min(t + ROW_MS, s.endMs)).toISOString(),
          ...(outside && { outside }),
        });
      }
      return rows;
    });
  const inDay = bookings.map((b) => ({
    startMs: Math.max(b.startMs, day.startMs),
    endMs: Math.min(b.endMs, day.endMs),
  }));
  return [...slice(open, false), ...slice(subtractSpans(mergeSpans(inDay), open), true)].sort((a, b) =>
    a.startUtc.localeCompare(b.startUtc)
  );
}

/**
 * PURA: pone cupos a las franjas de un día.
 *
 *  - Trabaja en la franja quien no tiene fila ese día (sigue al negocio) o
 *    tiene una con horas que la contienen; un día libre no trabaja.
 *  - Los cupos son los de turno que RECIBEN CITAS (`acceptsBookings`, por defecto sí): quien lo tiene apagado
 *    sigue en el tablero (el operador puede asignarle a mano) pero no suma capacidad.
 *  - `booked` cuenta las citas que ocupan la franja, estén asignadas o no; los cupos libres solo descuentan
 *    las que gastan un cupo: las sin asignar y las de quien suma capacidad. Es la regla del motor
 *    (`evaluateSlot`, `src/lib/agenda/capacity.ts`).
 *  - Un bloqueo del negocio apaga la franja entera. Mejora 3: un bloqueo CON profesional (su Google
 *    Calendar) solo lo saca a él (`busyStaffIds`): no suma cupo y su celda se ve ocupada.
 *  - Sin ningún profesional dado de alta hay una silla (como el motor).
 */
export function buildBoardSlots(input: {
  candidates: { startUtc: string; endUtc: string; outside?: boolean }[];
  members: { id: string; acceptsBookings?: boolean }[];
  shifts: Map<string, StaffShift>;
  sessions: (Pick<BoardBooking, "startUtc" | "endUtc"> & { staffId?: string | null })[];
  blocks: (Pick<BoardBooking, "startUtc" | "endUtc"> & { staffId?: string | null })[];
  date: string;
  timezone: string;
  now: Date;
  /** Respiro real: una cita deja libre su franja solo `bufferMinutes` después (y antes); no cambia `booked`. */
  bufferMinutes?: number;
}): BoardSlot[] {
  const { members, shifts, date, timezone: tz, now } = input;
  const padMs = Math.max(0, input.bufferMinutes ?? 0) * 60_000;
  return input.candidates.map((c) => {
    const startMin = wallClock(c.startUtc, tz).minutes;
    const endClock = wallClock(c.endUtc, tz);
    const endMin = endClock.day === date ? endClock.minutes : 1440;

    // Sin fila ese día: sigue el horario del negocio; día libre: no trabaja.
    const workingMembers = members.filter((m) => shiftCovers(shifts.get(m.id), startMin, endMin));
    const working = workingMembers.map((m) => m.id);
    // Mejora 3: quién está ocupado en su Google Calendar en esta franja.
    const busyStaffIds = [
      ...new Set(
        input.blocks
          .filter((b) => b.staffId && overlaps(c.startUtc, c.endUtc, b.startUtc, b.endUtc))
          .map((b) => b.staffId!)
      ),
    ];
    const seats = new Set(
      workingMembers.filter((m) => m.acceptsBookings !== false && !busyStaffIds.includes(m.id)).map((m) => m.id)
    );

    const crossing = input.sessions.filter((b) =>
      overlaps(c.startUtc, c.endUtc, b.startUtc, b.endUtc)
    );
    const booked = crossing.length;
    // Con respiro, también gasta cupo la cita que queda a menos de `bufferMinutes` de la franja.
    const touching =
      padMs > 0
        ? input.sessions.filter(
            (b) =>
              Date.parse(c.startUtc) < Date.parse(b.endUtc) + padMs &&
              Date.parse(b.startUtc) - padMs < Date.parse(c.endUtc)
          )
        : crossing;
    const consumed =
      members.length === 0 ? touching.length : touching.filter((b) => !b.staffId || seats.has(b.staffId)).length;
    const blocked = input.blocks.some((b) =>
      !b.staffId && overlaps(c.startUtc, c.endUtc, b.startUtc, b.endUtc)
    );
    // Los cupos de la franja son los de quienes pueden atender (sin contar a quien su calendario ocupa).
    const capacity =
      members.length === 0
        ? 1
        : workingMembers.filter((m) => m.acceptsBookings !== false && !busyStaffIds.includes(m.id)).length;

    return {
      startUtc: c.startUtc,
      endUtc: c.endUtc,
      time: timeInTz(c.startUtc, tz),
      workingStaffIds: working,
      busyStaffIds,
      capacity,
      booked,
      free: blocked || c.outside ? 0 : Math.max(0, capacity - consumed),
      blocked,
      ...(c.outside && { outside: true, capacity: 0 }),
      past: Date.parse(c.endUtc) <= now.getTime(),
    };
  });
}

export async function getBoard(
  organizationId: string,
  dateISO?: string,
  now: Date = new Date()
): Promise<BoardDto> {
  const db = getDb();
  const settings = await getSettings(organizationId);
  const tz = settings.timezone;
  const today = todayInTz(now, tz);
  const date = dateISO ?? today;
  if (!validDate(date)) {
    throw new SalonError("invalid_date", 422, "Fecha no válida (AAAA-MM-DD)");
  }

  const dayStart = zonedWallClockToUtc(date, "00:00", tz)!;
  const dayEnd = zonedWallClockToUtc(addDaysISO(date, 1), "00:00", tz)!;

  const weekday = weekdayKeyOf(date, tz);
  const dayIndex = weekday ? DAY_INDEX[weekday] : -1;
  const open = weekday ? (settings.weeklyHours[weekday] ?? []).length > 0 : false;

  const [members, schedules, rows, colors] = await Promise.all([
    db
      .select({ id: schema.staff.id, name: schema.staff.name, acceptsBookings: schema.staff.acceptsBookings })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.active, true)))
      .orderBy(asc(schema.staff.createdAt), asc(schema.staff.name)),
    db
      .select()
      .from(schema.staffSchedule)
      .where(
        scoped(
          schema.staffSchedule.organizationId,
          organizationId,
          eq(schema.staffSchedule.dayOfWeek, dayIndex)
        )
      ),
    db
      .select({
        booking: schema.booking,
        contactId: schema.contact.id,
        contactName: schema.contact.name,
        contactBirthdayDay: schema.contact.birthdayDay,
        contactBirthdayMonth: schema.contact.birthdayMonth,
        saleId: schema.serviceSale.id,
        serviceName: serviceNameSql(),
        serviceCategory: schema.service.category,
        comboName: schema.combo.name,
      })
      .from(schema.booking)
      .leftJoin(schema.contact, eq(schema.booking.contactId, schema.contact.id))
      .leftJoin(schema.service, eq(schema.booking.serviceId, schema.service.id))
      .leftJoin(schema.combo, eq(schema.booking.comboId, schema.combo.id))
      .leftJoin(schema.serviceSale, eq(schema.serviceSale.bookingId, schema.booking.id))
      .where(
        scoped(
          schema.booking.organizationId,
          organizationId,
          // Canceladas y no-show liberan el hueco; las de prueba no existen para la agenda real.
          // Paso 4: una reserva esperando su pago ocupa su silla mientras la retención siga vigente.
          or(
            inArray(schema.booking.status, ["agendada", "realizada"]),
            and(eq(schema.booking.status, "pendiente_pago"), gt(schema.booking.holdExpiresAt, new Date()))
          ),
          eq(schema.booking.isTest, false),
          gte(schema.booking.scheduledAt, new Date(dayStart.getTime() - LOOKBACK_MS)),
          lt(schema.booking.scheduledAt, dayEnd)
        )
      )
      .orderBy(asc(schema.booking.scheduledAt)),
    categoryColorMap(organizationId),
  ]);

  const bookings: BoardBooking[] = rows
    .filter(
      (r) =>
        r.booking.scheduledAt.getTime() + r.booking.durationMinutes * 60_000 >
        dayStart.getTime()
    )
    .map((r) => {
      const startUtc = r.booking.scheduledAt.toISOString();
      return {
        id: r.booking.id,
        kind: r.booking.kind,
        status: r.booking.status,
        source: r.booking.source,
        startUtc,
        endUtc: new Date(
          r.booking.scheduledAt.getTime() + r.booking.durationMinutes * 60_000
        ).toISOString(),
        time: timeInTz(startUtc, tz),
        durationMinutes: r.booking.durationMinutes,
        contact:
          r.contactId && r.contactName
            ? {
                id: r.contactId,
                name: r.contactName,
                birthdayDay: r.contactBirthdayDay,
                birthdayMonth: r.contactBirthdayMonth,
              }
            : null,
        staffId: r.booking.staffId,
        notes: r.booking.notes,
        formAnswers: parseStoredAnswers(r.booking.formAnswers),
        itemName: r.comboName ?? r.serviceName ?? null,
        categoryColor: colorOfCategory(colors, r.serviceCategory),
        sold: r.saleId !== null,
        googleConflict: r.booking.status === "agendada" && r.booking.googleConflictStart !== null,
      };
    });

  const sessions = bookings.filter((b) => b.kind === "session");
  const blocks = bookings.filter((b) => b.kind === "block");

  const candidates = boardRows(
    openIntervals(settings, date, date),
    sessions.map((b) => ({ startMs: Date.parse(b.startUtc), endMs: Date.parse(b.endUtc) })),
    { startMs: dayStart.getTime(), endMs: dayEnd.getTime() }
  );
  const slots = buildBoardSlots({
    candidates,
    members,
    shifts: new Map(schedules.map((s) => [s.staffId, s])),
    sessions,
    blocks,
    date,
    timezone: tz,
    now,
    bufferMinutes: settings.bufferMinutes,
  });

  return {
    date,
    timezone: tz,
    slotMinutes: settings.slotMinutes,
    bufferMinutes: settings.bufferMinutes,
    open,
    chairs: members,
    slots,
    bookings,
    nowTime: date === today ? hhmm(wallClock(now, tz).minutes) : null,
  };
}

/** La cita que se va a reasignar, con el nombre de su servicio u oferta para los mensajes. */
async function assignableBooking(organizationId: string, bookingId: string) {
  const [bk] = await getDb()
    .select({
      id: schema.booking.id,
      kind: schema.booking.kind,
      status: schema.booking.status,
      isTest: schema.booking.isTest,
      scheduledAt: schema.booking.scheduledAt,
      durationMinutes: schema.booking.durationMinutes,
      serviceId: schema.booking.serviceId,
      comboId: schema.booking.comboId,
      staffId: schema.booking.staffId,
      serviceName: serviceNameSql(),
      comboName: schema.combo.name,
    })
    .from(schema.booking)
    .leftJoin(schema.service, eq(schema.booking.serviceId, schema.service.id))
    .leftJoin(schema.combo, eq(schema.booking.comboId, schema.combo.id))
    .where(
      scoped(schema.booking.organizationId, organizationId, eq(schema.booking.id, bookingId))
    )
    .limit(1);
  if (!bk) throw new SalonError("not_found", 404, "La cita no existe");
  if (bk.kind !== "session" || bk.isTest || !["agendada", "realizada"].includes(bk.status)) {
    throw new SalonError("not_assignable", 409, "Esa cita no admite un profesional.");
  }
  return bk;
}

/**
 * Solo las citas que todavía vienen se validan contra la agenda. En las pasadas o realizadas, cambiar quién
 * atendió es corregir el registro.
 */
const needsValidation = (bk: { status: string; scheduledAt: Date }, now: Date): boolean =>
  bk.status === "agendada" && bk.scheduledAt.getTime() > now.getTime();

async function eligibilityFor(
  organizationId: string,
  bk: Awaited<ReturnType<typeof assignableBooking>>,
  db?: Parameters<typeof staffEligibility>[1]["db"]
) {
  const settings = await getSettings(organizationId);
  return staffEligibility(organizationId, {
    bookingId: bk.id,
    startMs: bk.scheduledAt.getTime(),
    durationMinutes: bk.durationMinutes,
    serviceId: bk.serviceId,
    comboId: bk.comboId,
    itemName: bk.comboName ?? bk.serviceName ?? "Esta cita",
    settings: { ...settings, minNoticeHours: 0 },
    db,
  });
}

/**
 * A quién se le puede dar una cita. `validated: false` = es pasada o realizada y vale cualquiera; si no, cada
 * profesional activo con el motivo por el que no puede (o `null`).
 */
export async function getBookingStaffOptions(
  organizationId: string,
  bookingId: string,
  now: Date = new Date()
): Promise<{ validated: boolean; options: { id: string; reason: string | null }[] }> {
  const bk = await assignableBooking(organizationId, bookingId);
  if (!needsValidation(bk, now)) return { validated: false, options: [] };
  const list = await eligibilityFor(organizationId, bk);
  return { validated: true, options: list.map((e) => ({ id: e.id, reason: e.rejection?.message ?? null })) };
}

/**
 * Asigna (o quita, con `null`) el profesional de una cita.
 *
 * En una cita que todavía viene, la persona tiene que poder atenderla (las reglas de crear una cita), y se
 * comprueba bajo el candado de la agenda. La base además impide dos citas activas de un profesional en el mismo
 * instante (índice único): ese choque llega como 23505 y se traduce a un 409.
 */
export async function assignBookingStaff(
  organizationId: string,
  bookingId: string,
  staffId: string | null
): Promise<void> {
  const db = getDb();
  const bk = await assignableBooking(organizationId, bookingId);

  let staffName = "";
  if (staffId) {
    const [member] = await db
      .select({ name: schema.staff.name, active: schema.staff.active })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.id, staffId)))
      .limit(1);
    if (!member) throw new SalonError("staff_not_found", 404, "El profesional no existe");
    if (!member.active) {
      throw new SalonError("staff_inactive", 409, `${member.name} está inactivo.`);
    }
    staffName = member.name;
  }

  const save = (conn: Pick<typeof db, "update">) =>
    conn
      .update(schema.booking)
      .set({ staffId, updatedAt: new Date() })
      .where(
        scoped(schema.booking.organizationId, organizationId, eq(schema.booking.id, bookingId))
      );

  try {
    if (staffId && staffId !== bk.staffId && needsValidation(bk, new Date())) {
      await db.transaction(async (tx) => {
        await lockAgenda(tx, organizationId);
        const mine = (await eligibilityFor(organizationId, bk, tx)).find((e) => e.id === staffId);
        if (mine?.rejection) throw new SalonError(mine.rejection.code, 409, mine.rejection.message);
        await save(tx);
      });
    } else await save(db);
  } catch (err) {
    if (isPgError(err, UNIQUE_VIOLATION)) {
      throw new SalonError(
        "staff_busy",
        409,
        staffId
          ? `${staffName} ya tiene una cita a esa hora.`
          : "Ya hay una cita sin asignar a esa hora."
      );
    }
    throw err;
  }

  // El evento de Google Calendar muestra quién atiende.
  await requestCalendarSync(organizationId, bookingId);
  publish(organizationId, { type: "booking.updated", data: { bookingId } });
}

/**
 * Agendar una cita desde la agenda por sillas: cliente + servicio u oferta +
 * hora + profesional.
 *
 * Valida contra el MISMO tablero que ve quien agenda para decir con claridad por
 * qué no cabe, y delega la creación al motor de citas de siempre (conectores,
 * enlace de reunión, lead y evento en vivo). La cita dura lo que dura el
 * servicio u oferta: puede abarcar varias franjas, y TODAS deben estar libres
 * (sin bloqueo, con cupo y, si hay profesional, que atienda toda la duración y no
 * tenga otra cita encima). Sin profesional («Cualquiera disponible») el motor
 * asigna a quien esté libre (`createSessionBooking`). Si dos personas agendan a
 * la vez el mismo hueco, el candado de la agenda y el índice único cierran la
 * carrera: la perdedora recibe `slot_taken`/`staff_busy`.
 */
export async function createBoardBooking(
  organizationId: string,
  input: {
    contactId: string;
    startUtc: string;
    serviceId?: string | null;
    comboId?: string | null;
    staffId?: string | null;
    notes?: string | null;
  }
): Promise<{ bookingId: string }> {
  const staffId = input.staffId ?? null;
  const startMs = Date.parse(input.startUtc);
  if (Number.isNaN(startMs)) throw new SalonError("invalid_start", 422, "La hora no es válida");
  if (startMs % AGENDA_STEP_MS !== 0) {
    throw new SalonError("invalid_start", 422, "La hora debe ser un múltiplo de 5 minutos.");
  }
  if (!input.serviceId === !input.comboId) {
    throw new SalonError("item_required", 422, "Elige el servicio u oferta");
  }
  const db = getDb();

  // El cliente tiene que ser de ESTE negocio: sin esto, un id ajeno o inventado
  // llegaba a la base como una violación de llave foránea (un 500).
  const [contact] = await db
    .select({ id: schema.contact.id })
    .from(schema.contact)
    .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, input.contactId)))
    .limit(1);
  if (!contact) throw new SalonError("contact_not_found", 404, "El cliente no existe.");

  // El servicio u oferta: activo, de este negocio, y de él sale la duración.
  const item = input.serviceId
    ? (
        await db
          .select({
            id: schema.service.id,
            name: schema.service.name,
            durationMinutes: schema.service.durationMinutes,
          })
          .from(schema.service)
          .where(
            scoped(
              schema.service.organizationId,
              organizationId,
              eq(schema.service.id, input.serviceId),
              eq(schema.service.active, true)
            )
          )
          .limit(1)
      )[0]
    : (
        await db
          .select({
            id: schema.combo.id,
            name: schema.combo.name,
            durationMinutes: schema.combo.durationMinutes,
          })
          .from(schema.combo)
          .where(
            scoped(
              schema.combo.organizationId,
              organizationId,
              eq(schema.combo.id, input.comboId!),
              eq(schema.combo.active, true)
            )
          )
          .limit(1)
      )[0];
  if (!item) throw new SalonError("item_not_found", 404, "El servicio u oferta no existe o está inactivo.");

  // Agendar a mano se salta el aviso mínimo (es para el cliente); todo lo demás se respeta.
  const settings = { ...(await getSettings(organizationId)), minNoticeHours: 0 };
  // Sin duración definida, la cita ocupa la duración por defecto de la agenda.
  const durationMinutes = item.durationMinutes ?? settings.slotMinutes;

  // Misma regla que el agente: lo decide el motor de disponibilidad (`findSlot`/`evaluateSlot`: horario
  // abierto, bloqueos, profesional, cupos y respiro). Aquí solo se traduce su veredicto a un motivo concreto.
  const rejection = await explainSlot(organizationId, startMs, {
    durationMinutes,
    serviceId: input.serviceId ?? null,
    comboId: input.comboId ?? null,
    staffId,
    allowExcludedStaff: !!staffId,
    itemName: item.name,
    settings,
  });
  if (rejection) throw new SalonError(rejection.code, 409, rejection.message);

  try {
    const result = await createSessionBooking({
      organizationId,
      contactId: input.contactId,
      startUtc: new Date(startMs).toISOString(),
      staffId,
      serviceId: input.serviceId ?? null,
      comboId: input.comboId ?? null,
      durationMinutes,
      notes: input.notes ?? null,
      source: "manual",
      requireOffer: false,
    });
    return { bookingId: result.booking.id };
  } catch (err) {
    if (err instanceof BookingError) {
      if (err.code === "not_found") throw new SalonError("contact_not_found", 404, err.message);
      if (err.code === "invalid") throw new SalonError("invalid_booking", 422, err.message);
      throw new SalonError(
        staffId ? "staff_busy" : "slot_taken",
        409,
        "Ese horario acaba de ocuparse: alguien más lo tomó hace un instante. Elige otra hora."
      );
    }
    throw err;
  }
}
