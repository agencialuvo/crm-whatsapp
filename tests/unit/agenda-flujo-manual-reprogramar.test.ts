import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettings } from "@/server/agenda/settings";

/**
 * Reprogramar, agendar a mano y la regla de los 5 minutos, sin Postgres: el motor y las rutas son los de verdad;
 * solo se sustituyen la base (filas por tabla), la sesión y los candados de módulo.
 *
 * La base de mentira NO aplica los `where`: cada prueba carga justo las filas que la consulta real devolvería.
 * La única distinción es que la cita que se busca por id se pide con `limit(1)` y la agenda del rango, sin él.
 *
 * Lima es UTC−5. El 10 de diciembre de 2026 es jueves: 09:00–12:00 locales = 14:00Z–17:00Z.
 */

const h = vi.hoisted(() => ({
  rows: {
    staff: [] as unknown[],
    staffSchedule: [] as unknown[],
    booking: [] as unknown[],
    bookingById: [] as unknown[],
    service: [] as unknown[],
    serviceStaff: [] as unknown[],
    contact: [] as unknown[],
  },
  selects: 0,
}));

const SETTINGS = {
  weeklyHours: { thu: [{ start: "09:00", end: "12:00" }] },
  slotMinutes: 30,
  bufferMinutes: 0,
  minNoticeHours: 0,
  maxDaysAhead: 7,
  timezone: "America/Lima",
} as unknown as CalendarSettings;

vi.mock("@/lib/db", async () => {
  const schema = await import("@/lib/db/schema");
  const select = () => {
    h.selects += 1;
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
  return { schema, getDb: () => ({ select }) };
});

vi.mock("@/server/agenda/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/agenda/settings")>()),
  getSettings: async () => SETTINGS,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  withAuth:
    (handler: (session: unknown, req: Request) => Promise<Response>) =>
    (req: Request) =>
      handler({ organizationId: "org_1", role: "owner", userId: "usr_1" }, req),
}));
vi.mock("@/server/agenda/flag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/agenda/flag")>()),
  agendaEnabled: () => true,
  agendaDisabledResponse: () => new Response(null, { status: 404 }),
}));
vi.mock("@/server/business/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/business/http")>()),
  salonGate: () => null,
}));
vi.mock("@/server/business/saas-guard", () => ({
  moduleGate: async () => null,
  getPlanAccess: async () => ({ unrestricted: true, modules: [], planName: "test" }),
}));

const DAY = "2026-12-10";
const at = (hhmm: string) => `${DAY}T${hhmm}:00.000Z`;
const hora = (iso: string) => iso.slice(11, 16);
const NOW = new Date(at("12:00"));

const sesion = (id: string, from: string, minutes: number, staffId: string | null = null) => ({
  id,
  kind: "session",
  staffId,
  scheduledAt: new Date(at(from)),
  durationMinutes: minutes,
});
const persona = (id: string, acceptsBookings = true) => ({ id, acceptsBookings, createdAt: new Date(0) });
/** La fila que devuelve la búsqueda de la cita a mover. */
const cita = (from: string, minutes: number, staffId: string | null = null) => ({
  scheduledAt: new Date(at(from)),
  durationMinutes: minutes,
  serviceId: null,
  comboId: null,
  staffId,
});

beforeEach(() => {
  for (const key of Object.keys(h.rows) as (keyof typeof h.rows)[]) h.rows[key] = [];
  h.selects = 0;
});

describe("reprogramar (computeRescheduleSlots)", () => {
  const horas = async (id = "b1") => {
    const { computeRescheduleSlots } = await import("@/server/agenda/availability");
    const slots = await computeRescheduleSlots("org_1", id, { fromISO: DAY, toISO: DAY, settings: SETTINGS, now: NOW });
    return slots?.map((s) => ({
      start: hora(s.startUtc),
      minutes: (Date.parse(s.endUtc) - Date.parse(s.startUtc)) / 60_000,
    }));
  };

  it("usa la duración real de la cita, no la duración por defecto", async () => {
    h.rows.bookingById = [cita("14:00", 60)];
    h.rows.booking = [sesion("b1", "14:00", 60)];
    const out = await horas();
    expect(out!.length).toBeGreaterThan(0);
    expect(new Set(out!.map((s) => s.minutes))).toEqual(new Set([60]));
    expect(out!.at(-1)!.start).toBe("16:00"); // 60 min: la última termina al cierre
  });

  it("la propia cita no estorba y su hora actual no se vuelve a ofrecer", async () => {
    h.rows.bookingById = [cita("14:40", 60)];
    h.rows.booking = [sesion("b2", "14:00", 40), sesion("b1", "14:40", 60)];
    // Libre desde las 14:40 (donde hoy está b1): 14:40 (fuera, es la actual), 15:40 y la que acaba al cierre.
    expect((await horas())!.map((s) => s.start)).toEqual(["15:40", "16:00"]);
  });

  it("quien ya la atiende sigue valiendo aunque haya dejado de recibir citas", async () => {
    h.rows.staff = [persona("ana", false), persona("beto")];
    h.rows.bookingById = [cita("14:00", 60, "ana")];
    h.rows.booking = [sesion("b1", "14:00", 60, "ana"), sesion("b2", "14:00", 180, "beto")];
    expect((await horas())!.map((s) => s.start)).toEqual(["15:00", "16:00"]);
  });

  it("una cita que no es de este negocio devuelve null", async () => {
    expect(await horas("ajena")).toBeUndefined();
    const { computeRescheduleSlots } = await import("@/server/agenda/availability");
    expect(await computeRescheduleSlots("org_1", "ajena")).toBeNull();
  });
});

describe("agendar a mano (GET /api/negocio/agenda/huecos)", () => {
  type Start = { startUtc: string; free: number; staffIds: string[] };
  const pedir = async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      const { GET } = await import("@/app/api/negocio/agenda/huecos/route");
      const res = await GET(new Request(`http://crm.test/api/negocio/agenda/huecos?date=${DAY}&serviceId=svc_1`));
      expect(res.status).toBe(200);
      return ((await res.json()) as { starts: Start[] }).starts;
    } finally {
      vi.useRealTimers();
    }
  };

  it("ofrece cada 5 minutos donde la cita quepa entera, con la duración del servicio", async () => {
    h.rows.service = [{ minutes: 40 }];
    const starts = await pedir();
    // 09:00–12:00 con 40 min: de 14:00Z a 16:20Z, de 5 en 5.
    expect(starts).toHaveLength(29);
    expect(starts.slice(0, 3).map((s) => hora(s.startUtc))).toEqual(["14:00", "14:05", "14:10"]);
    expect(hora(starts.at(-1)!.startUtc)).toBe("16:20");
  });

  it("no ofrece horas que pisan una cita, y sí la que empieza justo al terminar", async () => {
    h.rows.service = [{ minutes: 40 }];
    h.rows.booking = [sesion("b1", "14:30", 35)];
    const starts = (await pedir()).map((s) => hora(s.startUtc));
    expect(starts).not.toContain("14:00");
    expect(starts).not.toContain("15:00");
    expect(starts[0]).toBe("15:05");
  });

  it("dice quién puede tomar cada hora, incluido quien no «recibe citas»", async () => {
    h.rows.service = [{ minutes: 30 }];
    h.rows.staff = [persona("ana"), persona("beto"), persona("luis", false)];
    h.rows.booking = [sesion("b1", "14:00", 30, "ana")];
    const byHour = new Map((await pedir()).map((s) => [hora(s.startUtc), s]));
    expect(byHour.get("14:00")).toMatchObject({ staffIds: ["beto", "luis"], free: 1 });
    expect(byHour.get("14:30")).toMatchObject({ staffIds: ["ana", "beto", "luis"], free: 2 });
  });
});

describe("regla de múltiplos de 5 minutos", () => {
  const agendar = async (startUtc: string) => {
    const { createBoardBooking } = await import("@/server/business/board");
    return createBoardBooking("org_1", { contactId: "ct_1", startUtc, serviceId: "svc_1" });
  };

  it.each([at("14:03"), at("14:01"), `${DAY}T14:00:30.000Z`])("rechaza %s sin consultar la base", async (when) => {
    await expect(agendar(when)).rejects.toMatchObject({
      code: "invalid_start",
      status: 422,
      message: "La hora debe ser un múltiplo de 5 minutos.",
    });
    expect(h.selects).toBe(0);
  });

  it("un múltiplo de 5 fuera de la media hora pasa esa regla", async () => {
    // Sigue hasta buscar al cliente, que aquí no existe.
    await expect(agendar(at("14:35"))).rejects.toMatchObject({ code: "contact_not_found" });
  });

  it("al reservar vale cualquier instante en que la cita quepa, se haya ofrecido o no", async () => {
    const { findSlot } = await import("@/server/agenda/availability");
    const buscar = (when: string) =>
      findSlot("org_1", when, { durationMinutes: 40, settings: SETTINGS, now: NOW });
    h.rows.booking = [sesion("b1", "15:00", 30)];
    expect(await buscar(at("15:35"))).toMatchObject({ startUtc: at("15:35"), endUtc: at("16:15") });
    expect(await buscar(at("14:40"))).toBeNull(); // pisa la de las 15:00
    expect(await buscar(at("16:25"))).toBeNull(); // no cabe antes del cierre
  });
});
