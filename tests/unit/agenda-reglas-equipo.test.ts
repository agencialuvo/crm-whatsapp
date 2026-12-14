import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettings } from "@/server/agenda/settings";

/**
 * Las reglas de mover, agendar y cancelar, sin Postgres: el motor y el servicio son los de verdad; se sustituyen la
 * base (filas por tabla) y los efectos (conector, calendario, automatizaciones, avisos).
 *
 * La base de mentira NO aplica los `where`: cada prueba carga las filas que la consulta real devolvería. La cita que
 * se busca por id se pide con `limit(1)` y la agenda del rango, sin él.
 */

const h = vi.hoisted(() => ({
  rows: {
    staff: [] as unknown[],
    staffSchedule: [] as unknown[],
    booking: [] as unknown[],
    bookingById: [] as unknown[],
    contact: [] as unknown[],
    lead: [] as unknown[],
    serviceStaff: [] as unknown[],
    serviceSale: [] as unknown[],
  },
  updates: [] as Record<string, unknown>[],
  inserts: [] as Record<string, unknown>[],
  rescheduled: vi.fn(),
}));

const SETTINGS = {
  weeklyHours: { thu: [{ start: "09:00", end: "18:00" }] },
  slotMinutes: 30,
  bufferMinutes: 0,
  minNoticeHours: 48,
  maxDaysAhead: 30,
  timezone: "America/Lima",
  connector: "enlace-fijo",
} as unknown as CalendarSettings;

vi.mock("@/lib/db", async () => {
  const schema = await import("@/lib/db/schema");
  const select = () => {
    let table: unknown;
    let limited = false;
    const rows = () => {
      if (table === schema.booking) return limited ? h.rows.bookingById : h.rows.booking;
      const name = (Object.keys(h.rows) as (keyof typeof h.rows)[]).find(
        (k) => k !== "bookingById" && (schema as Record<string, unknown>)[k] === table
      );
      return name ? h.rows[name] : [];
    };
    const chain = {
      from: (t: unknown) => ((table = t), chain),
      where: () => chain,
      orderBy: () => chain,
      groupBy: () => chain,
      limit: () => ((limited = true), chain),
      then: (ok: (r: unknown[]) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve(rows()).then(ok, fail),
    };
    return chain;
  };
  /** Lo que `returning()` devuelve: la fila insertada o la cita buscada, con los cambios encima. */
  const written = (values: Record<string, unknown>) => {
    const row = { ...(h.inserts.at(-1) ?? (h.rows.bookingById[0] as object)), ...values };
    const chain = {
      where: () => chain,
      returning: () => chain,
      then: (ok: (r: unknown[]) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve([row]).then(ok, fail),
    };
    return chain;
  };
  const db: Record<string, unknown> = {
    select,
    update: () => ({ set: (v: Record<string, unknown>) => (h.updates.push(v), written(v)) }),
    insert: () => ({ values: (v: Record<string, unknown>) => (h.inserts.push(v), written(v)) }),
    execute: async () => [],
    transaction: async (run: (tx: unknown) => unknown) => run(db),
  };
  return { schema, getDb: () => db };
});

vi.mock("@/server/agenda/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/agenda/settings")>()),
  getSettings: async () => SETTINGS,
}));
vi.mock("@/server/agenda/connectors", () => ({
  bindConnector: async () => ({ createMeeting: async () => ({ joinUrl: null, externalId: null }) }),
  markConnectorAuthError: async () => {},
}));
vi.mock("@/server/agenda/calendar-sync/sync", () => ({ requestCalendarSync: async () => {} }));
vi.mock("@/server/agenda/citas-contacto", () => ({ citasDelContacto: async () => [] }));
vi.mock("@/server/automation/triggers", () => ({
  onBookingRescheduled: h.rescheduled,
  onBookingCreated: async () => {},
  onBookingClosed: async () => {},
  onBookingCompleted: async () => {},
  onBookingConfirmed: async () => {},
  onBookingNoShow: async () => {},
}));
vi.mock("@/server/leads/auto-stage", () => ({ advanceLeadForContact: async () => {} }));
vi.mock("@/server/events/bus", () => ({ publish: () => {} }));
vi.mock("@/server/notifications/service", () => ({ notify: async () => {} }));

// 2026-12-10 es jueves; Lima es UTC−5: 09:00–18:00 locales = 14:00Z–23:00Z.
const at = (hhmm: string) => `2026-12-10T${hhmm}:00.000Z`;
const NOW = new Date(at("12:00"));

const persona = (id: string, name: string, acceptsBookings = true) => ({ id, name, acceptsBookings, createdAt: new Date(0) });
const CONFIRMADA = new Date(at("12:00"));
/** Una cita de 45 min ya confirmada. */
const cita = (over: Record<string, unknown> = {}) => ({
  id: "b1",
  kind: "session",
  status: "agendada",
  staffId: "ana",
  serviceId: null,
  comboId: null,
  scheduledAt: new Date(at("15:00")),
  durationMinutes: 45,
  confirmedAt: CONFIRMADA,
  busySource: null,
  externalRef: null,
  isTest: false,
  contactId: "ct_1",
  meetingLink: null,
  linkPending: false,
  ...over,
});
/** Deja la cita `b1` como la que se busca por id y como parte de la agenda del día. */
function conCita(over: Record<string, unknown> = {}, ...otras: unknown[]) {
  h.rows.bookingById = [cita(over)];
  h.rows.booking = [cita(over), ...otras];
}

const mover = async (startUtc: string, over: Record<string, unknown> = {}) => {
  const { rescheduleBooking } = await import("@/server/agenda/service");
  return rescheduleBooking({ organizationId: "org_1", bookingId: "b1", startUtc, now: NOW, manual: true, ...over });
};
const cancelar = async () => {
  const { cancelBooking } = await import("@/server/agenda/service");
  return cancelBooking({ organizationId: "org_1", bookingId: "b1" });
};

beforeEach(() => {
  for (const key of Object.keys(h.rows) as (keyof typeof h.rows)[]) h.rows[key] = [];
  h.updates.length = 0;
  h.inserts.length = 0;
  h.rescheduled.mockReset();
  h.rows.staff = [persona("ana", "Ana")];
});

describe("aviso mínimo: es para el cliente, no para el equipo", () => {
  // Con 48 h de aviso, hoy mismo queda dentro del aviso.
  const agendar = async (source: "manual" | "ai") => {
    const { createSessionBooking } = await import("@/server/agenda/service");
    return createSessionBooking({
      organizationId: "org_1",
      contactId: "ct_1",
      startUtc: at("17:00"),
      source,
      staffId: "ana",
      requireOffer: false,
      now: NOW,
    });
  };

  it("el equipo agenda dentro del aviso", async () => {
    await agendar("manual");
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0]).toMatchObject({ staffId: "ana", scheduledAt: new Date(at("17:00")) });
  });

  it("el agente no", async () => {
    await expect(agendar("ai")).rejects.toMatchObject({ code: "slot_taken" });
    expect(h.inserts).toHaveLength(0);
  });

  it("mover a mano tampoco lo exige; el agente al mover, sí", async () => {
    conCita();
    await expect(mover(at("17:00"), { manual: false })).rejects.toMatchObject({ code: "slot_taken" });
    await expect(mover(at("17:00"))).resolves.toBeTruthy();
  });
});

describe("la confirmación del cliente", () => {
  beforeEach(() => {
    h.rows.staff = [persona("ana", "Ana"), persona("beto", "Beto")];
    conCita();
  });

  it("cambiar solo de profesional la conserva y no rearma recordatorios", async () => {
    await mover(at("15:00"), { staffId: "beto" });
    expect(h.updates[0]).toMatchObject({ staffId: "beto" });
    expect(h.updates[0]).not.toHaveProperty("confirmedAt");
    expect(h.rescheduled).not.toHaveBeenCalled();
  });

  it("cambiar la hora la borra, rearma recordatorios y deja al mismo profesional", async () => {
    await mover(at("16:15"));
    expect(h.updates[0]).toMatchObject({ staffId: "ana", confirmedAt: null, scheduledAt: new Date(at("16:15")) });
    expect(h.rescheduled).toHaveBeenCalledOnce();
  });
});

describe("mover a mano a otra persona", () => {
  beforeEach(() => conCita());

  it("vale quien tiene «Recibe citas» apagado", async () => {
    h.rows.staff = [persona("ana", "Ana"), persona("carla", "Carla", false)];
    await mover(at("15:00"), { staffId: "carla" });
    expect(h.updates[0]).toMatchObject({ staffId: "carla" });
  });

  it("en su día libre se rechaza con el motivo y sin cambiar nada", async () => {
    h.rows.staff = [persona("omar", "Omar")];
    h.rows.staffSchedule = [{ staffId: "omar", dayOfWeek: 4, isOff: true, startTime: "09:00", endTime: "18:00" }];
    await expect(mover(at("15:00"), { staffId: "omar" })).rejects.toMatchObject({
      code: "slot_taken",
      message: expect.stringContaining("Omar no atiende"),
    });
    expect(h.updates).toHaveLength(0);
  });

  it("si quien la tiene está ocupado a esa hora, no la pasa a otro a escondidas", async () => {
    h.rows.staff = [persona("ana", "Ana"), persona("beto", "Beto")];
    conCita({}, cita({ id: "b2", scheduledAt: new Date(at("18:00")) }));
    await expect(mover(at("18:15"))).rejects.toMatchObject({
      code: "slot_taken",
      message: expect.stringContaining("Ana ya tiene una cita"),
    });
    expect(h.updates).toHaveLength(0);
  });
});

describe("una cita realizada o cobrada es historial", () => {
  it("realizada: no se cancela ni se mueve", async () => {
    conCita({ status: "realizada" });
    await expect(cancelar()).rejects.toMatchObject({ code: "not_allowed" });
    await expect(mover(at("17:00"))).rejects.toMatchObject({ code: "not_allowed" });
    expect(h.updates).toHaveLength(0);
  });

  it("cobrada: no se cancela", async () => {
    conCita();
    h.rows.serviceSale = [{ id: "sls_1" }];
    await expect(cancelar()).rejects.toMatchObject({ code: "not_allowed" });
    expect(h.updates).toHaveLength(0);
  });

  it("agendada y sin cobrar: se cancela (queda el registro)", async () => {
    conCita();
    await cancelar();
    expect(h.updates).toEqual([expect.objectContaining({ status: "cancelada" })]);
  });
});
