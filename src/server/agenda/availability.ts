import { and, asc, eq, gte, inArray, lte, max } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  addDaysISO,
  eachDateInRange,
  expandWorkingDayToUtc,
  format12h,
  labelInTz,
  overlaps,
  todayInTz,
  weekdayKeyOf,
  zonedWallClockToUtc,
  type SlotUtc,
} from "@/lib/time/slots";
import { getSettings, type CalendarSettings } from "@/server/agenda/settings";
import { itemDurationMinutes } from "@/server/agenda/item-duration";

export { itemDurationMinutes };
import {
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
 * PURA: expande el horario semanal a slots candidatos en UTC. Sin BD, sin
 * reloj — se testea sola (tests/unit/availability.test.ts).
 */
export function buildCandidateSlots(
  settings: CalendarSettings,
  fromISO: string,
  toISO: string
): SlotUtc[] {
  const tz = settings.timezone;
  const candidates: SlotUtc[] = [];
  for (const date of eachDateInRange(fromISO, toISO)) {
    const weekday = weekdayKeyOf(date, tz);
    if (!weekday) continue;
    const intervals = settings.weeklyHours[weekday] ?? [];
    if (intervals.length === 0) continue; // día cerrado
    candidates.push(
      ...expandWorkingDayToUtc(
        date,
        intervals,
        tz,
        settings.slotMinutes,
        settings.bufferMinutes
      )
    );
  }
  return candidates;
}

/**
 * PURA: descarta lo que ya pasó (con aviso mínimo) y lo que se solapa con algo
 * ocupado, ordena y etiqueta.
 */
export function filterFreeSlots(
  candidates: SlotUtc[],
  busy: SlotUtc[],
  opts: { now: Date; minNoticeHours: number; timezone: string }
): AvailableSlot[] {
  const minStartMs = opts.now.getTime() + opts.minNoticeHours * 3_600_000;
  return candidates
    .filter((c) => Date.parse(c.startUtc) >= minStartMs)
    .filter(
      (c) =>
        !busy.some((b) => overlaps(c.startUtc, c.endUtc, b.startUtc, b.endUtc))
    )
    .sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc))
    .map((c) => ({ ...c, label: labelInTz(c.startUtc, opts.timezone) }));
}

/**
 * Qué cita se quiere poner: cuánto dura, de qué servicio u oferta (para saber quién lo da) y, si se pidió,
 * con qué profesional. Todo opcional: sin nada es una franja estándar con cualquiera del equipo.
 */
export type SlotTarget = {
  /** Duración real de la cita; sin ella, una franja (`slotMinutes`). */
  durationMinutes?: number;
  serviceId?: string | null;
  comboId?: string | null;
  /** Persona específica («con Ana»). */
  staffId?: string | null;
  /** El operador asigna a mano: vale aunque la persona tenga «Recibe citas» apagado. */
  allowExcludedStaff?: boolean;
};

/** Un hueco reservable con los profesionales que lo pueden tomar, en el orden en que se intentan. */
export type BookableSlot = AvailableSlot & { staffIds: string[] };

/** Lo mínimo que se necesita para leer: la base o una transacción (la reserva lee DENTRO de su candado). */
type Reader = Pick<ReturnType<typeof getDb>, "select">;

type AvailabilityOpts = SlotTarget & {
  fromISO?: string;
  toISO?: string;
  excludeBookingId?: string;
  now?: Date;
  settings?: CalendarSettings;
  db?: Reader;
};

/** Una cita de hasta 600 min que empezó el día anterior todavía ocupa el principio del rango. */
const LOOKBACK_MS = 24 * 3_600_000;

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
  input: { fromUtc: Date; toUtc: Date; target: SlotTarget }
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
            // Canceladas y no-show liberan el hueco.
            inArray(schema.booking.status, ["agendada", "realizada"]),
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
    const verdict = evaluateSlot(
      {
        members: input.snapshot.members,
        sessions: input.snapshot.sessions,
        timezone: input.timezone,
        staffBusy: input.snapshot.staffBusy,
      },
      {
        startMs,
        endMs,
        providers: input.snapshot.providers,
        staffId: input.target.staffId ?? null,
        allowExcludedStaff: input.target.allowExcludedStaff,
        excludeBookingId: input.excludeBookingId,
      }
    );
    if (!verdict.ok) continue;
    const startUtc = new Date(startMs).toISOString();
    out.push({
      startUtc,
      endUtc: new Date(endMs).toISOString(),
      label: labelInTz(startUtc, input.timezone),
      staffIds: verdict.staffIds,
    });
  }
  return out.sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc));
}

/** Los empalmes se redondean hacia arriba a este paso, para no ofrecer horas como «9:37» por un bloqueo de Google. */
const FOLLOW_ON_ROUND_MS = 5 * 60_000;

/**
 * PURA: candidatos «de empalme». Además de la cuadrícula (`slotMinutes + bufferMinutes`), un hueco puede empezar
 * justo cuando termina una cita o un bloqueo que ya existe, más el respiro. Sin esto, un servicio de 35 min a las
 * 9:00 dejaba perdidos los minutos hasta el siguiente punto de la cuadrícula (10:00 en vez de 9:35).
 *
 * Solo cuentan las citas y bloqueos que le importan a ESTA cita: los del negocio (sin profesional), las citas sin
 * asignar y las de quien puede atenderla (si se pidió una persona, solo la suya). Los que ya caen en la cuadrícula
 * no se duplican. Estos instantes son solo CANDIDATOS: `bookableSlots` les exige después la duración completa, el
 * horario abierto, el aviso mínimo y cupo, igual que a los de la cuadrícula.
 */
export function followOnCandidates(input: {
  snapshot: Pick<AgendaSnapshot, "sessions" | "blocks" | "staffBusy" | "providers">;
  staffId?: string | null;
  bufferMinutes: number;
  durationMinutes: number;
  /** Ventana en que se aceptan (ms epoch). */
  fromMs: number;
  toMs: number;
  /** `startUtc` que ya existen (la cuadrícula). */
  existing: ReadonlySet<string>;
}): SlotUtc[] {
  const { snapshot, staffId } = input;
  const relevant = (id: string | null): boolean => {
    if (id === null) return true;
    if (staffId) return id === staffId;
    return !snapshot.providers || snapshot.providers.length === 0 || snapshot.providers.includes(id);
  };
  const ends: number[] = [
    ...snapshot.blocks.map((b) => b.endMs),
    ...snapshot.sessions.filter((s) => relevant(s.staffId)).map((s) => s.endMs),
    ...(snapshot.staffBusy ?? []).filter((b) => relevant(b.staffId)).map((b) => b.endMs),
  ];
  const buffer = Math.max(0, input.bufferMinutes) * 60_000;
  const out: SlotUtc[] = [];
  const seen = new Set(input.existing);
  for (const end of ends) {
    const startMs = Math.ceil((end + buffer) / FOLLOW_ON_ROUND_MS) * FOLLOW_ON_ROUND_MS;
    if (startMs < input.fromMs || startMs > input.toMs) continue;
    const startUtc = new Date(startMs).toISOString();
    if (seen.has(startUtc)) continue;
    seen.add(startUtc);
    out.push({ startUtc, endUtc: new Date(startMs + input.durationMinutes * 60_000).toISOString() });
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

  const candidates = buildCandidateSlots(settings, from, to);
  if (candidates.length === 0) return [];

  // Etapa 2.2: con un servicio u oferta y sin duración pedida, la de su catálogo (no la franja estándar).
  const target: SlotTarget = await resolveSlotTarget(opts?.db ?? getDb(), organizationId, opts ?? {});
  const snapshot = await loadSnapshot(opts?.db ?? getDb(), organizationId, {
    fromUtc: zonedWallClockToUtc(from, "00:00", tz) ?? new Date(0),
    toUtc:
      zonedWallClockToUtc(addDaysISO(to, 1), "00:00", tz) ??
      new Date(now.getTime() + 86_400_000 * 61),
    target,
  });

  // Empalme: además de la cuadrícula, desde donde termina cada cita o bloqueo aplicable (+ respiro). La reserva
  // (`findSlot`) pasa por aquí, así que acepta esos mismos instantes.
  const durationMinutes = durationOf(target, settings);
  const fromMs = zonedWallClockToUtc(from, "00:00", tz)?.getTime() ?? 0;
  const toMs = zonedWallClockToUtc(addDaysISO(to, 1), "00:00", tz)?.getTime() ?? now.getTime() + 86_400_000 * 61;
  const followOn = followOnCandidates({
    snapshot,
    staffId: target.staffId ?? null,
    bufferMinutes: settings.bufferMinutes,
    durationMinutes,
    fromMs,
    toMs,
    existing: new Set(candidates.map((c) => c.startUtc)),
  });

  // Respiro REAL: cada cita ya agendada ocupa también `bufferMinutes` antes y después, así una cita nueva
  // nunca queda pegada a otra (ni por la cuadrícula ni por un empalme).
  const pad = Math.max(0, settings.bufferMinutes) * 60_000;
  const padded: AgendaSnapshot =
    pad > 0
      ? { ...snapshot, sessions: snapshot.sessions.map((s) => ({ ...s, startMs: s.startMs - pad, endMs: s.endMs + pad })) }
      : snapshot;

  return bookableSlots({
    candidates: followOn.length > 0 ? [...candidates, ...followOn] : candidates,
    open: openIntervals(settings, from, to),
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

  const slots = await bookable(organizationId, {
    ...opts,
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

/** Una cita o un bloqueo, ya con sus instantes (lo que necesita el cálculo de ocupación). */
export type BusyRow = { kind: "session" | "block"; startUtc: string; endUtc: string };

/**
 * PURA: qué intervalos NO se pueden ofrecer, dadas las citas del rango y el
 * número de sillas. Es la vista AGREGADA del multicupo (sin mirar quién atiende cada cita); el motor ya
 * decide por profesional con `evaluateSlot` (`src/lib/agenda/capacity.ts`).
 *
 *  - Un BLOQUEO manual ocupa su intervalo completo sea cual sea el número de
 *    sillas: es tiempo que el negocio no atiende, no una cita más.
 *  - Con N sillas, el negocio solo se llena cuando N citas coinciden EN EL
 *    TIEMPO: se barre la línea de tiempo y se devuelven los tramos donde hay N
 *    o más citas a la vez, con su duración real. (Contar solo las que empiezan
 *    a la misma hora dejaba pasar citas de distinta duración que sí se pisan, y
 *    ignoraba cuánto dura cada una.)
 *  - Con una sola silla es exactamente lo de siempre: cada cita ocupa su
 *    intervalo.
 */
export function buildBusyIntervals(rows: BusyRow[], chairs: number): SlotUtc[] {
  const capacity = Math.max(1, Math.floor(chairs));
  const busy: SlotUtc[] = rows
    .filter((r) => r.kind === "block")
    .map((r) => ({ startUtc: r.startUtc, endUtc: r.endUtc }));

  // Barrido: +1 al empezar una cita, −1 al terminar. Al empatar en el tiempo,
  // primero se cierran las que terminan: dos citas pegadas (10:00–10:30 y
  // 10:30–11:00) nunca cuentan como simultáneas.
  const events: { at: number; delta: 1 | -1 }[] = [];
  for (const r of rows) {
    if (r.kind !== "session") continue;
    const start = Date.parse(r.startUtc);
    const end = Date.parse(r.endUtc);
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) continue;
    events.push({ at: start, delta: 1 }, { at: end, delta: -1 });
  }
  events.sort((a, b) => a.at - b.at || a.delta - b.delta);

  let active = 0;
  let fullSince: number | null = null;
  for (const ev of events) {
    active += ev.delta;
    if (active >= capacity && fullSince === null) {
      fullSince = ev.at;
    } else if (active < capacity && fullSince !== null) {
      if (ev.at > fullSince) {
        busy.push({
          startUtc: new Date(fullSince).toISOString(),
          endUtc: new Date(ev.at).toISOString(),
        });
      }
      fullSince = null;
    }
  }
  return busy;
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
      message: `${what} dura ${input.durationMinutes} min y no cabe: el negocio cierra a las ${format12h(new Date(containing.endMs), tz)}. Elige una hora más temprana.`,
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
 * quien agenda a mano: el motor sigue decidiendo, esto solo traduce su veredicto. Un instante que cumple todo pero no
 * es ni de la cuadrícula ni un empalme se reporta como `slot_off_grid`.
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
  if (rejection) return rejection;
  const slot = await findSlot(organizationId, new Date(startMs).toISOString(), {
    ...target,
    excludeBookingId: opts.excludeBookingId,
    now,
    settings,
    db,
  });
  return slot
    ? null
    : {
        code: "slot_off_grid",
        message: `Esa hora no está entre las que ofrece la agenda (cada ${settings.slotMinutes + Math.max(0, settings.bufferMinutes)} min desde que abre, o justo al terminar otra cita más el respiro).`,
      };
}
