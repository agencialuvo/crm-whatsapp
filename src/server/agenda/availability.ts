import { and, asc, eq, gt, gte, inArray, lte, max, or } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  addDaysISO,
  AGENDA_STEP_MS,
  chainStarts,
  eachDateInRange,
  format12h,
  labelInTz,
  subtractSpans,
  todayInTz,
  weekdayKeyOf,
  zonedWallClockToUtc,
  type SlotUtc,
  type Span,
} from "@/lib/time/slots";
import { getSettings, type CalendarSettings } from "@/server/agenda/settings";
import { itemDurationMinutes } from "@/server/agenda/item-duration";

export { itemDurationMinutes };
import {
  DAY_INDEX,
  dayLoadMinutes,
  evaluateSlot,
  memberWorks,
  orderStaffForAssignment,
  staffIsBusy,
  type CapacityMember,
  type CapacitySession,
  type StaffBusy,
  type StaffShift,
} from "@/lib/agenda/capacity";

/**
 * 015 — Motor de disponibilidad:
 *   horario semanal del negocio − bloqueos manuales − tramos sin nadie libre.
 *
 * OFRECER y VALIDAR son cosas distintas. Se ofrecen horas «encadenadas» dentro de cada ventana libre
 * (`offerCandidates`); al reservar solo se exige que la cita QUEPA en ese instante (`findSlot`), con la misma
 * regla de cupos, horario, bloqueos y respiro. El respiro (`bufferMinutes`) va solo entre citas.
 *
 * Cupos (`src/lib/agenda/capacity.ts`): una hora tiene tantos cupos como profesionales que reciben citas,
 * dan ese servicio, trabajan TODA la duración de la cita y no tienen otra encima. Sin equipo, una silla.
 *
 * Limitación v1 documentada (Constitución VII): NO lee calendarios externos.
 * Es una decisión, no un olvido: meter al proveedor en este camino acoplaría su
 * latencia y sus caídas a la pantalla que más se usa. Los compromisos de fuera
 * se reflejan con bloqueos manuales.
 */

export type AvailableSlot = SlotUtc & { label: string };

/**
 * Qué cita se quiere poner: cuánto dura, de qué servicio u oferta (para saber quién lo da) y, si se pidió,
 * con qué profesional. Todo opcional: sin nada es una franja estándar con cualquiera del equipo.
 */
export type SlotTarget = {
  /** Duración real de la cita; sin ella, la duración por defecto (`slotMinutes`). */
  durationMinutes?: number;
  serviceId?: string | null;
  comboId?: string | null;
  /** Persona específica («con Ana»). */
  staffId?: string | null;
  /** El operador asigna a mano: vale aunque la persona tenga «Recibe citas» apagado. */
  allowExcludedStaff?: boolean;
  /**
   * Enlaces de reserva — respiro PROPIO del tipo de evento: aire que esta cita exige respecto a la que va ANTES y a la
   * que va DESPUÉS. Se combina con el del negocio como el mayor de los dos (nunca menos que `bufferMinutes`). Sin
   * ellos, el respiro del negocio en los dos lados, como siempre.
   */
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
};

/** El respiro (en ms) que esta cita exige antes y después, y el hueco que separa dos citas iguales encadenadas. */
export function targetBuffersMs(
  businessBufferMinutes: number,
  target: Pick<SlotTarget, "bufferBeforeMinutes" | "bufferAfterMinutes">
): { before: number; after: number; chain: number } {
  const base = Math.max(0, businessBufferMinutes);
  const before = Math.max(base, target.bufferBeforeMinutes ?? 0) * 60_000;
  const after = Math.max(base, target.bufferAfterMinutes ?? 0) * 60_000;
  return { before, after, chain: Math.max(before, after) };
}

/** Un hueco reservable con los profesionales que lo pueden tomar, en el orden en que se intentan. */
export type BookableSlot = AvailableSlot & {
  staffIds: string[];
  /** Solo para quien agenda a mano: quiénes pueden, incluidos los que no «reciben citas». */
  assignableIds?: string[];
};

/** Lo mínimo que se necesita para leer: la base o una transacción (la reserva lee DENTRO de su candado). */
type Reader = Pick<ReturnType<typeof getDb>, "select">;

type AvailabilityOpts = SlotTarget & {
  fromISO?: string;
  toISO?: string;
  excludeBookingId?: string;
  now?: Date;
  settings?: CalendarSettings;
  db?: Reader;
  /** Agendar a mano: todas las horas (cada 5 min) en que cabe, con `assignableIds`. */
  anyTime?: boolean;
  /** Validar instantes concretos en vez de calcular las horas que se ofrecen. */
  candidates?: SlotUtc[];
};

/**
 * Un bloqueo (hasta 600 min, o un día completo: 1 500 min en un día de cambio de hora) que empezó antes todavía
 * ocupa el principio del rango.
 */
const LOOKBACK_MS = 26 * 3_600_000;

/** Lo que se lee de la base para calcular cupos. */
export type AgendaSnapshot = {
  members: CapacityMember[];
  sessions: CapacitySession[];
  blocks: { startMs: number; endMs: number }[];
  /** Mejora 3: bloqueos de UN profesional (su Google Calendar): lo sacan solo a él. */
  staffBusy?: StaffBusy[];
  /** Quiénes dan el servicio u oferta pedido; `null` = todo el equipo. */
  providers: string[] | null;
};

async function loadSnapshot(
  db: Reader,
  organizationId: string,
  input: { fromUtc: Date; toUtc: Date; target: SlotTarget; now?: Date }
): Promise<AgendaSnapshot> {
  const { target } = input;
  const [members, schedules, rows, providerRows] = await Promise.all([
    db
      .select({
        id: schema.staff.id,
        acceptsBookings: schema.staff.acceptsBookings,
        createdAt: schema.staff.createdAt,
      })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.active, true))),
    db
      .select({
        staffId: schema.staffSchedule.staffId,
        dayOfWeek: schema.staffSchedule.dayOfWeek,
        isOff: schema.staffSchedule.isOff,
        startTime: schema.staffSchedule.startTime,
        endTime: schema.staffSchedule.endTime,
      })
      .from(schema.staffSchedule)
      .where(scoped(schema.staffSchedule.organizationId, organizationId)),
    db
      .select({
        id: schema.booking.id,
        kind: schema.booking.kind,
        staffId: schema.booking.staffId,
        scheduledAt: schema.booking.scheduledAt,
        durationMinutes: schema.booking.durationMinutes,
      })
      .from(schema.booking)
      .where(
        scoped(
          schema.booking.organizationId,
          organizationId,
          and(
            // Canceladas y no-show liberan el hueco. Paso 4: una reserva esperando su pago lo retiene mientras su plazo siga
            // vigente (vencido, el hueco ya está libre aunque el barrido no haya pasado).
            or(
              inArray(schema.booking.status, ["agendada", "realizada"]),
              and(eq(schema.booking.status, "pendiente_pago"), gt(schema.booking.holdExpiresAt, input.now ?? new Date()))
            ),
            // Sandbox: una cita de prueba no consume la agenda real.
            eq(schema.booking.isTest, false),
            gte(schema.booking.scheduledAt, new Date(input.fromUtc.getTime() - LOOKBACK_MS)),
            lte(schema.booking.scheduledAt, input.toUtc)
          )
        )
      ),
    target.serviceId
      ? db
          .select({ staffId: schema.serviceStaff.staffId })
          .from(schema.serviceStaff)
          .where(
            scoped(
              schema.serviceStaff.organizationId,
              organizationId,
              eq(schema.serviceStaff.serviceId, target.serviceId)
            )
          )
      : target.comboId
        ? db
            .select({ staffId: schema.comboStaff.staffId })
            .from(schema.comboStaff)
            .where(
              scoped(schema.comboStaff.organizationId, organizationId, eq(schema.comboStaff.comboId, target.comboId))
            )
        : Promise.resolve([] as { staffId: string }[]),
  ]);

  const shiftsBy = new Map<string, Map<number, StaffShift>>();
  for (const s of schedules) {
    const map = shiftsBy.get(s.staffId) ?? new Map<number, StaffShift>();
    map.set(s.dayOfWeek, { isOff: s.isOff, startTime: s.startTime, endTime: s.endTime });
    shiftsBy.set(s.staffId, map);
  }

  const sessions: CapacitySession[] = [];
  const blocks: AgendaSnapshot["blocks"] = [];
  const staffBusy: StaffBusy[] = [];
  for (const r of rows) {
    const startMs = r.scheduledAt.getTime();
    const endMs = startMs + r.durationMinutes * 60_000;
    // Mejora 3: un bloqueo CON profesional (su Google Calendar) solo lo saca a él; sin profesional, a todos.
    if (r.kind === "block") {
      if (r.staffId) staffBusy.push({ staffId: r.staffId, startMs, endMs });
      else blocks.push({ startMs, endMs });
    } else sessions.push({ id: r.id, staffId: r.staffId, startMs, endMs });
  }

  return {
    members: members.map((m) => ({
      id: m.id,
      acceptsBookings: m.acceptsBookings,
      createdAtMs: m.createdAt.getTime(),
      shifts: shiftsBy.get(m.id) ?? new Map(),
    })),
    sessions,
    blocks,
    staffBusy,
    providers: providerRows.length > 0 ? providerRows.map((r) => r.staffId) : null,
  };
}

/**
 * PURA: los tramos en que el negocio abre, en UTC, para cada día de [from, to]. Una cita tiene que caber
 * ENTERA en uno de ellos: un servicio de 60 min no empieza media hora antes de cerrar.
 */
export function openIntervals(
  settings: Pick<CalendarSettings, "weeklyHours" | "timezone">,
  fromISO: string,
  toISO: string
): { startMs: number; endMs: number }[] {
  const out: { startMs: number; endMs: number }[] = [];
  for (const date of eachDateInRange(fromISO, toISO)) {
    const weekday = weekdayKeyOf(date, settings.timezone);
    if (!weekday) continue;
    for (const iv of settings.weeklyHours[weekday] ?? []) {
      const start = zonedWallClockToUtc(date, iv.start, settings.timezone);
      const end = zonedWallClockToUtc(date, iv.end, settings.timezone);
      if (start && end && end > start) out.push({ startMs: start.getTime(), endMs: end.getTime() });
    }
  }
  return out;
}

/**
 * PURA: de las franjas candidatas, las que se pueden reservar para esta cita: con aviso mínimo, enteras
 * dentro del horario, sin bloqueo encima en toda su duración y con alguien que la pueda atender.
 */
export function bookableSlots(input: {
  candidates: SlotUtc[];
  open: { startMs: number; endMs: number }[];
  snapshot: AgendaSnapshot;
  durationMinutes: number;
  target: SlotTarget;
  excludeBookingId?: string | null;
  now: Date;
  minNoticeHours: number;
  timezone: string;
  /** Añade `assignableIds` (agendar a mano). */
  listAssignable?: boolean;
}): BookableSlot[] {
  const minStartMs = input.now.getTime() + input.minNoticeHours * 3_600_000;
  const span = input.durationMinutes * 60_000;
  const out: BookableSlot[] = [];
  for (const c of input.candidates) {
    const startMs = Date.parse(c.startUtc);
    const endMs = startMs + span;
    if (Number.isNaN(startMs) || startMs < minStartMs) continue;
    if (!input.open.some((o) => startMs >= o.startMs && endMs <= o.endMs)) continue;
    if (input.snapshot.blocks.some((b) => b.startMs < endMs && startMs < b.endMs)) continue;
    const ctx = {
      members: input.snapshot.members,
      sessions: input.snapshot.sessions,
      timezone: input.timezone,
      staffBusy: input.snapshot.staffBusy,
    };
    const query = {
      startMs,
      endMs,
      providers: input.snapshot.providers,
      staffId: input.target.staffId ?? null,
      allowExcludedStaff: input.target.allowExcludedStaff,
      excludeBookingId: input.excludeBookingId,
    };
    const verdict = evaluateSlot(ctx, query);
    if (!verdict.ok) continue;
    const startUtc = new Date(startMs).toISOString();
    out.push({
      startUtc,
      endUtc: new Date(endMs).toISOString(),
      label: labelInTz(startUtc, input.timezone),
      staffIds: verdict.staffIds,
      ...(input.listAssignable && {
        assignableIds: input.snapshot.members
          .filter((m) => evaluateSlot(ctx, { ...query, staffId: m.id, allowExcludedStaff: true }).ok)
          .map((m) => m.id),
      }),
    });
  }
  return out.sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc));
}

/** El turno de un profesional recorta las ventanas de ese día (sin turno guardado = horario del negocio). */
function shiftSpans(member: CapacityMember, date: string, open: Span[], timezone: string): Span[] {
  const weekday = weekdayKeyOf(date, timezone);
  const shift = weekday ? member.shifts.get(DAY_INDEX[weekday]) : undefined;
  if (!shift) return open;
  if (shift.isOff) return [];
  const from = zonedWallClockToUtc(date, shift.startTime.slice(0, 5), timezone)?.getTime();
  const to = zonedWallClockToUtc(date, shift.endTime.slice(0, 5), timezone)?.getTime();
  if (from === undefined || to === undefined) return open;
  return open
    .map((o) => ({ startMs: Math.max(o.startMs, from), endMs: Math.min(o.endMs, to) }))
    .filter((o) => o.endMs > o.startMs);
}

/**
 * PURA: las horas que se OFRECEN. Por cada día y cada persona que puede atender (sin equipo, una silla) se sacan sus
 * ventanas libres —horario abierto ∩ su turno, menos bloqueos y menos sus citas ensanchadas con el respiro— y en
 * cada una se encadenan horas (`chainStarts`). Así el respiro queda solo entre citas, nunca junto a un bloqueo ni al
 * cierre. Son CANDIDATOS: `bookableSlots` decide después cupos y aviso mínimo.
 *
 * Las citas sin asignar gastan un cupo pero no se sabe de quién: se miran las ventanas con ellas y sin ellas.
 */
export function offerCandidates(input: {
  settings: Pick<CalendarSettings, "weeklyHours" | "timezone" | "bufferMinutes">;
  fromISO: string;
  toISO: string;
  snapshot: AgendaSnapshot;
  durationMinutes: number;
  target: Pick<SlotTarget, "staffId" | "allowExcludedStaff" | "bufferBeforeMinutes" | "bufferAfterMinutes">;
  excludeBookingId?: string | null;
}): SlotUtc[] {
  const { settings, snapshot, target } = input;
  const tz = settings.timezone;
  const { before, after, chain: buffer } = targetBuffersMs(settings.bufferMinutes, target);
  const duration = input.durationMinutes * 60_000;
  const sessions = snapshot.sessions.filter((s) => s.id !== input.excludeBookingId);
  // La cita nueva exige `before` de aire respecto a la que la precede y `after` respecto a la que la sigue.
  const padded = (list: CapacitySession[]): Span[] =>
    list.map((s) => ({ startMs: s.startMs - after, endMs: s.endMs + before }));
  const unassigned = padded(sessions.filter((s) => s.staffId === null));

  const members =
    snapshot.members.length === 0
      ? [null]
      : snapshot.members.filter((m) =>
          target.staffId
            ? m.id === target.staffId && (m.acceptsBookings || !!target.allowExcludedStaff)
            : m.acceptsBookings && (!snapshot.providers?.length || snapshot.providers.includes(m.id))
        );

  const starts = new Set<number>();
  for (const date of eachDateInRange(input.fromISO, input.toISO)) {
    const open = openIntervals(settings, date, date);
    if (open.length === 0) continue;
    for (const m of members) {
      const own = m
        ? [
            ...padded(sessions.filter((s) => s.staffId === m.id)),
            ...(snapshot.staffBusy ?? []).filter((b) => b.staffId === m.id),
          ]
        : // Sin equipo, toda cita ocupa la única «silla» del negocio.
          padded(sessions);
      const free = subtractSpans(m ? shiftSpans(m, date, open, tz) : open, [...snapshot.blocks, ...own]);
      for (const t of chainStarts(free, duration, buffer)) starts.add(t);
      if (m && unassigned.length > 0) {
        for (const t of chainStarts(subtractSpans(free, unassigned), duration, buffer)) starts.add(t);
      }
    }
  }
  return [...starts]
    .sort((a, b) => a - b)
    .map((t) => ({ startUtc: new Date(t).toISOString(), endUtc: new Date(t + duration).toISOString() }));
}

/** Todos los instantes cada 5 min dentro del horario (agendar a mano). */
function everyStep(open: Span[], durationMinutes: number): SlotUtc[] {
  const out: SlotUtc[] = [];
  const duration = durationMinutes * 60_000;
  for (const o of open) {
    const first = Math.ceil(o.startMs / AGENDA_STEP_MS) * AGENDA_STEP_MS;
    for (let t = first; t + duration <= o.endMs; t += AGENDA_STEP_MS) {
      out.push({ startUtc: new Date(t).toISOString(), endUtc: new Date(t + duration).toISOString() });
    }
  }
  return out;
}

/** Duración de la cita: la pedida o, sin ella, una franja. (`bookable` ya completó la del servicio u oferta.) */
const durationOf = (target: SlotTarget, settings: CalendarSettings): number =>
  target.durationMinutes && target.durationMinutes > 0 ? target.durationMinutes : settings.slotMinutes;

/**
 * La duración real de la cita: la pedida; si no, la de su servicio u oferta; y solo si no hay ninguna, la
 * franja estándar (`slotMinutes`, que aplica `durationOf`).
 */
export async function resolveSlotTarget<T extends SlotTarget>(
  db: Reader,
  organizationId: string,
  target: T
): Promise<T> {
  if (target.durationMinutes && target.durationMinutes > 0) return target;
  const minutes = await itemDurationMinutes(db, organizationId, target);
  return minutes ? { ...target, durationMinutes: minutes } : target;
}

/** Los huecos reservables CON los profesionales que los pueden tomar (para el diálogo «Agendar cita» del tablero). */
export async function computeBookableSlots(organizationId: string, opts?: AvailabilityOpts): Promise<BookableSlot[]> {
  return bookable(organizationId, opts);
}

/**
 * Las horas para MOVER una cita desde el panel: con su duración y su servicio reales, sin que ella misma estorbe y
 * sin re-ofrecer su hora actual. Si la atiende alguien activo, solo valen SUS horas (mover no le cambia el
 * profesional; aunque haya dejado de recibir citas); si no, las de cualquiera libre. Es del equipo, así que no
 * aplica el aviso mínimo. Igual que valida `rescheduleBooking`. `null` = la cita no existe en este negocio.
 */
export async function computeRescheduleSlots(
  organizationId: string,
  bookingId: string,
  opts?: Pick<AvailabilityOpts, "fromISO" | "toISO" | "settings" | "now" | "anyTime">
): Promise<AvailableSlot[] | null> {
  const [booking] = await getDb()
    .select({
      scheduledAt: schema.booking.scheduledAt,
      durationMinutes: schema.booking.durationMinutes,
      serviceId: schema.booking.serviceId,
      comboId: schema.booking.comboId,
      staffId: schema.booking.staffId,
    })
    .from(schema.booking)
    .where(scoped(schema.booking.organizationId, organizationId, eq(schema.booking.id, bookingId)))
    .limit(1);
  if (!booking) return null;
  const settings = opts?.settings ?? (await getSettings(organizationId));
  const own =
    booking.staffId && (await isActiveStaff(getDb(), organizationId, booking.staffId)) ? booking.staffId : null;
  const slots = await computeAvailability(organizationId, {
    ...opts,
    settings: { ...settings, minNoticeHours: 0 },
    durationMinutes: booking.durationMinutes,
    serviceId: booking.serviceId,
    comboId: booking.comboId,
    excludeBookingId: bookingId,
    ...(own && { staffId: own, allowExcludedStaff: true }),
  });
  const current = booking.scheduledAt.toISOString();
  return slots.filter((s) => s.startUtc !== current);
}

export async function computeAvailability(
  organizationId: string,
  opts?: AvailabilityOpts
): Promise<AvailableSlot[]> {
  return (await bookable(organizationId, opts)).map(({ startUtc, endUtc, label }) => ({ startUtc, endUtc, label }));
}

async function bookable(organizationId: string, opts?: AvailabilityOpts): Promise<BookableSlot[]> {
  const settings = opts?.settings ?? (await getSettings(organizationId));
  const now = opts?.now ?? new Date();
  const tz = settings.timezone;

  const from = opts?.fromISO ?? todayInTz(now, tz);
  const to = opts?.toISO ?? addDaysISO(from, settings.maxDaysAhead);

  const open = openIntervals(settings, from, to);
  if (open.length === 0) return [];

  // Etapa 2.2: con un servicio u oferta y sin duración pedida, la de su catálogo (no la duración por defecto).
  const target: SlotTarget = await resolveSlotTarget(opts?.db ?? getDb(), organizationId, opts ?? {});
  const snapshot = await loadSnapshot(opts?.db ?? getDb(), organizationId, {
    fromUtc: zonedWallClockToUtc(from, "00:00", tz) ?? new Date(0),
    toUtc:
      zonedWallClockToUtc(addDaysISO(to, 1), "00:00", tz) ??
      new Date(now.getTime() + 86_400_000 * 61),
    target,
    now,
  });

  const durationMinutes = durationOf(target, settings);
  const candidates =
    opts?.candidates ??
    (opts?.anyTime
      ? everyStep(open, durationMinutes)
      : offerCandidates({
          settings,
          fromISO: from,
          toISO: to,
          snapshot,
          durationMinutes,
          target,
          excludeBookingId: opts?.excludeBookingId,
        }));

  // Respiro REAL: cada cita ya agendada ocupa también `bufferMinutes` antes y después, así una cita nueva
  // nunca queda pegada a otra. Los bloqueos y el cierre no lo llevan.
  const gap = targetBuffersMs(settings.bufferMinutes, target);
  const padded: AgendaSnapshot =
    gap.before > 0 || gap.after > 0
      ? {
          ...snapshot,
          sessions: snapshot.sessions.map((s) => ({ ...s, startMs: s.startMs - gap.after, endMs: s.endMs + gap.before })),
        }
      : snapshot;

  return bookableSlots({
    candidates,
    open,
    listAssignable: opts?.anyTime,
    snapshot: padded,
    durationMinutes,
    target,
    excludeBookingId: opts?.excludeBookingId,
    now,
    minNoticeHours: settings.minNoticeHours,
    timezone: tz,
  });
}

/**
 * Re-valida que un instante concreto siga libre para ESTA cita (su duración, su servicio y, si se pidió, su
 * profesional) y devuelve quiénes la pueden tomar, en el orden en que se intentan. Se llama AL CONFIRMAR,
 * nunca al ofrecer. `excludeBookingId` permite reprogramar sin que la propia cita se bloquee a sí misma.
 *
 * Solo recalcula ±1 día alrededor del instante pedido. La reserva lo llama con la transacción que tiene el
 * candado de la agenda (`db`): lo que lee ya incluye lo que confirmó la reserva anterior.
 */
export async function findSlot(
  organizationId: string,
  whenISO: string,
  opts?: SlotTarget & { excludeBookingId?: string; now?: Date; settings?: CalendarSettings; db?: Reader }
): Promise<BookableSlot | null> {
  const target = Date.parse(whenISO);
  if (Number.isNaN(target)) return null;

  const settings = opts?.settings ?? (await getSettings(organizationId));
  const db = opts?.db ?? getDb();
  const dayInTz = todayInTz(new Date(target), settings.timezone);

  // Validar no es ofrecer: se comprueba ESTE instante, esté o no en la lista encadenada.
  const slots = await bookable(organizationId, {
    ...opts,
    candidates: [{ startUtc: new Date(target).toISOString(), endUtc: new Date(target).toISOString() }],
    anyTime: false,
    fromISO: addDaysISO(dayInTz, -1),
    toISO: addDaysISO(dayInTz, 1),
    settings,
    db,
  });
  const slot = slots.find((s) => Date.parse(s.startUtc) === target);
  if (!slot || slot.staffIds.length <= 1) return slot ?? null;

  // Varios libres: se ordenan por carga del día y por quién lleva más tiempo sin recibir una cita.
  const dayStart = zonedWallClockToUtc(dayInTz, "00:00", settings.timezone)!.getTime();
  const dayEnd = zonedWallClockToUtc(addDaysISO(dayInTz, 1), "00:00", settings.timezone)!.getTime();
  const snapshot = await loadSnapshot(db, organizationId, {
    fromUtc: new Date(dayStart),
    toUtc: new Date(dayEnd),
    target: {},
    now: opts?.now,
  });
  const last = await db
    .select({ staffId: schema.booking.staffId, at: max(schema.booking.createdAt) })
    .from(schema.booking)
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        eq(schema.booking.kind, "session"),
        eq(schema.booking.isTest, false),
        inArray(schema.booking.staffId, slot.staffIds)
      )
    )
    .groupBy(schema.booking.staffId);

  return {
    ...slot,
    staffIds: orderStaffForAssignment(slot.staffIds, {
      members: snapshot.members,
      loadMinutes: dayLoadMinutes(snapshot.sessions, dayStart, dayEnd, opts?.excludeBookingId),
      lastAssignedMs: new Map(
        last.flatMap((r) => (r.staffId && r.at ? [[r.staffId, r.at.getTime()] as const] : []))
      ),
    }),
  };
}

/** ¿Existe en este negocio y está activo? */
export async function isActiveStaff(db: Reader, organizationId: string, staffId: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.staff.id })
    .from(schema.staff)
    .where(
      scoped(schema.staff.organizationId, organizationId, eq(schema.staff.id, staffId), eq(schema.staff.active, true))
    )
    .limit(1);
  return rows.length > 0;
}

/** Un profesional activo y, si no puede atender ESA cita, por qué (`rejection: null` = puede). */
export type StaffEligibility = { id: string; rejection: SlotRejection | null };

/**
 * Quién del equipo puede quedarse con una cita que YA existe (reasignarla), con las mismas reglas que al crearla:
 * horario del negocio, bloqueos, servicio, turno y día libre, Google Calendar, otras citas, cupos y respiro. La
 * propia cita no se estorba. A mano vale también quien tiene «Recibe citas» apagado. El aviso mínimo lo quita
 * quien llama (es del cliente, no del equipo).
 */
export async function staffEligibility(
  organizationId: string,
  input: {
    bookingId: string;
    startMs: number;
    durationMinutes: number;
    serviceId: string | null;
    comboId: string | null;
    itemName: string;
    settings: CalendarSettings;
    now?: Date;
    db?: Reader;
  }
): Promise<StaffEligibility[]> {
  const db = input.db ?? getDb();
  const tz = input.settings.timezone;
  const day = todayInTz(new Date(input.startMs), tz);
  const from = addDaysISO(day, -1);
  const to = addDaysISO(day, 1);
  const snapshot = await loadSnapshot(db, organizationId, {
    fromUtc: zonedWallClockToUtc(from, "00:00", tz) ?? new Date(0),
    toUtc: zonedWallClockToUtc(addDaysISO(to, 1), "00:00", tz) ?? new Date(input.startMs + 86_400_000 * 2),
    target: { serviceId: input.serviceId, comboId: input.comboId },
  });
  const names = await db
    .select({ id: schema.staff.id, name: schema.staff.name })
    .from(schema.staff)
    .where(scoped(schema.staff.organizationId, organizationId));
  const staffNames = new Map(names.map((n) => [n.id, n.name]));
  const open = openIntervals(input.settings, from, to);
  return snapshot.members.map((m) => ({
    id: m.id,
    rejection: diagnoseSlot({
      startMs: input.startMs,
      durationMinutes: input.durationMinutes,
      open,
      snapshot,
      target: { staffId: m.id, allowExcludedStaff: true },
      excludeBookingId: input.bookingId,
      now: input.now ?? new Date(),
      minNoticeHours: input.settings.minNoticeHours,
      bufferMinutes: input.settings.bufferMinutes,
      timezone: tz,
      itemName: input.itemName,
      staffNames,
    }),
  }));
}

/**
 * Los profesionales que reciben citas (activos y con «Recibe citas»), para decirle al agente a quién puede
 * nombrar. Vacío = sin equipo: la cita no lleva profesional.
 */
export async function bookableStaff(organizationId: string): Promise<{ id: string; name: string }[]> {
  return getDb()
    .select({ id: schema.staff.id, name: schema.staff.name })
    .from(schema.staff)
    .where(
      scoped(
        schema.staff.organizationId,
        organizationId,
        eq(schema.staff.active, true),
        eq(schema.staff.acceptsBookings, true)
      )
    )
    .orderBy(asc(schema.staff.createdAt), asc(schema.staff.name));
}

/** Por qué un horario NO se puede reservar, dicho para una persona. `code` es estable (lo usan las rutas y los tests). */
export type SlotRejection = { code: string; message: string };

/**
 * PURA: el motivo concreto por el que un instante no se puede reservar, o `null` si el motor lo aceptaría.
 * Sigue el mismo orden que `bookableSlots`/`evaluateSlot` (aviso, horario abierto, bloqueos, profesional, cupos y,
 * al final, el respiro entre citas) para que lo que se explica sea lo que de verdad lo rechaza.
 */
export function diagnoseSlot(input: {
  startMs: number;
  durationMinutes: number;
  open: { startMs: number; endMs: number }[];
  snapshot: AgendaSnapshot;
  target: SlotTarget;
  excludeBookingId?: string | null;
  now: Date;
  minNoticeHours: number;
  bufferMinutes: number;
  timezone: string;
  /** Nombre del servicio u oferta, para el mensaje. */
  itemName?: string;
  staffNames: ReadonlyMap<string, string>;
}): SlotRejection | null {
  const { startMs, snapshot, target, timezone: tz } = input;
  const endMs = startMs + input.durationMinutes * 60_000;
  const what = input.itemName ?? "La cita";
  if (startMs < input.now.getTime()) return { code: "slot_past", message: "Esa hora ya pasó." };
  if (startMs < input.now.getTime() + input.minNoticeHours * 3_600_000) {
    return {
      code: "slot_notice",
      message: `Esa hora queda dentro del aviso mínimo para agendar (${input.minNoticeHours} h de anticipación).`,
    };
  }
  const containing = input.open.find((o) => startMs >= o.startMs && startMs < o.endMs);
  if (!containing) return { code: "slot_closed", message: "El negocio no atiende a esa hora." };
  if (endMs > containing.endMs) {
    return {
      code: "slot_too_short",
      message: `${what} dura ${input.durationMinutes} min y no cabe: el negocio cierra a las ${format12h(new Date(containing.endMs), tz).replace(/\.$/, "")}. Elige una hora más temprana.`,
    };
  }
  if (snapshot.blocks.some((b) => b.startMs < endMs && startMs < b.endMs)) {
    return {
      code: "slot_blocked",
      message: "Parte de ese horario está bloqueada (un bloqueo del negocio o un evento de Google Calendar).",
    };
  }

  const ctx = { members: snapshot.members, sessions: snapshot.sessions, timezone: tz, staffBusy: snapshot.staffBusy };
  const query = {
    startMs,
    endMs,
    providers: snapshot.providers,
    staffId: target.staffId ?? null,
    allowExcludedStaff: target.allowExcludedStaff,
    excludeBookingId: input.excludeBookingId,
  };
  const verdict = evaluateSlot(ctx, query);
  const crossing = snapshot.sessions.filter(
    (s) => s.id !== input.excludeBookingId && s.startMs < endMs && startMs < s.endMs
  );
  const gives = (id: string) => !snapshot.providers || snapshot.providers.length === 0 || snapshot.providers.includes(id);

  if (!verdict.ok) {
    if (snapshot.members.length === 0) {
      return target.staffId
        ? { code: "staff_not_found", message: "El profesional no existe o está inactivo." }
        : { code: "slot_full", message: "Ya hay una cita en ese horario: el negocio atiende una a la vez." };
    }
    if (target.staffId) {
      const m = snapshot.members.find((x) => x.id === target.staffId);
      if (!m) return { code: "staff_not_found", message: "El profesional no existe o está inactivo." };
      const name = input.staffNames.get(m.id) ?? "El profesional";
      if (!gives(m.id)) return { code: "staff_not_assigned", message: `${name} no da ${what}.` };
      if (!memberWorks(m, startMs, endMs, tz)) {
        return { code: "staff_off_shift", message: `${name} no atiende durante todo ese servicio.` };
      }
      if (staffIsBusy(snapshot.staffBusy, m.id, startMs, endMs)) {
        return { code: "staff_busy", message: `${name} está ocupado en su Google Calendar en ese tramo.` };
      }
      if (crossing.some((s) => s.staffId === m.id)) {
        return { code: "staff_busy", message: `${name} ya tiene una cita en ese tramo.` };
      }
      if (!m.acceptsBookings && !target.allowExcludedStaff) {
        return { code: "staff_no_bookings", message: `${name} no recibe citas.` };
      }
      return {
        code: "slot_full",
        message: "Ya no quedan cupos: hay citas sin profesional asignado que ocupan ese tramo.",
      };
    }
    const receiving = snapshot.members.filter((m) => m.acceptsBookings);
    const giving = receiving.filter((m) => gives(m.id));
    if (giving.length === 0) return { code: "no_staff_free", message: `Nadie del equipo da ${what}.` };
    const working = giving.filter((m) => memberWorks(m, startMs, endMs, tz));
    if (working.length === 0) {
      return { code: "no_staff_free", message: "Nadie del equipo atiende durante todo ese horario." };
    }
    const calendarFree = working.filter((m) => !staffIsBusy(snapshot.staffBusy, m.id, startMs, endMs));
    if (calendarFree.length === 0) {
      return {
        code: "no_staff_free",
        message: "Quienes dan este servicio están ocupados en su Google Calendar en ese tramo.",
      };
    }
    const withoutSession = calendarFree.filter((m) => !crossing.some((s) => s.staffId === m.id));
    if (withoutSession.length === 0) {
      return {
        code: "no_staff_free",
        message: `Quienes dan ${what} ya tienen una cita en ese tramo. Elige otra hora o asigna a alguien a mano.`,
      };
    }
    return {
      code: "slot_full",
      message: "Ya no quedan cupos: hay citas sin profesional asignado que ocupan ese tramo.",
    };
  }

  // Cabe, pero ¿deja el respiro entre citas?
  const pad = Math.max(0, input.bufferMinutes) * 60_000;
  if (pad > 0) {
    const padded = evaluateSlot(
      { ...ctx, sessions: snapshot.sessions.map((s) => ({ ...s, startMs: s.startMs - pad, endMs: s.endMs + pad })) },
      query
    );
    if (!padded.ok) {
      return {
        code: "slot_buffer",
        message: `Falta el respiro de ${input.bufferMinutes} min entre citas. Elige una hora que deje ese margen (por ejemplo, justo después del respiro).`,
      };
    }
  }
  return null;
}

/**
 * Explica POR QUÉ no se puede reservar un instante para esta cita (o `null` si se puede). Lo usan las pantallas de
 * quien agenda a mano: `findSlot` sigue decidiendo, esto solo traduce su veredicto.
 */
export async function explainSlot(
  organizationId: string,
  startMs: number,
  opts: SlotTarget & { itemName?: string; excludeBookingId?: string; now?: Date; settings?: CalendarSettings; db?: Reader }
): Promise<SlotRejection | null> {
  const settings = opts.settings ?? (await getSettings(organizationId));
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const tz = settings.timezone;
  const day = todayInTz(new Date(startMs), tz);
  const from = addDaysISO(day, -1);
  const to = addDaysISO(day, 1);
  const target: SlotTarget = await resolveSlotTarget(db, organizationId, opts);
  const snapshot = await loadSnapshot(db, organizationId, {
    fromUtc: zonedWallClockToUtc(from, "00:00", tz) ?? new Date(0),
    toUtc: zonedWallClockToUtc(addDaysISO(to, 1), "00:00", tz) ?? new Date(startMs + 86_400_000 * 2),
    target,
    now,
  });
  const names = await db
    .select({ id: schema.staff.id, name: schema.staff.name })
    .from(schema.staff)
    .where(scoped(schema.staff.organizationId, organizationId));
  const rejection = diagnoseSlot({
    startMs,
    durationMinutes: durationOf(target, settings),
    open: openIntervals(settings, from, to),
    snapshot,
    target,
    excludeBookingId: opts.excludeBookingId,
    now,
    minNoticeHours: settings.minNoticeHours,
    bufferMinutes: settings.bufferMinutes,
    timezone: tz,
    itemName: opts.itemName,
    staffNames: new Map(names.map((n) => [n.id, n.name])),
  });
  return rejection;
}
