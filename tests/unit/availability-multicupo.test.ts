import { describe, expect, it } from "vitest";
import { bookableSlots, type AgendaSnapshot } from "@/server/agenda/availability";

/**
 * Multicupo (módulo SALON): con N profesionales el negocio se llena cuando N citas coinciden EN EL TIEMPO; un
 * bloqueo, en cambio, siempre ocupa su intervalo. Citas sin profesional asignado, horas en UTC.
 */

const at = (hhmm: string) => Date.parse(`2026-10-19T${hhmm}:00.000Z`);
const span = (from: string, to: string) => ({ startMs: at(from), endMs: at(to) });
const session = (from: string, to: string, n = 0) => ({ id: `${from}-${n}`, staffId: null, ...span(from, to) });

const team = (chairs: number) =>
  Array.from({ length: chairs }, (_, i) => ({ id: `s${i}`, acceptsBookings: true, createdAtMs: i, shifts: new Map() }));

/** De las horas probadas, las que admiten una cita de `minutes`. `chairs` 0 = sin equipo (una sola silla). */
function libres(probar: string[], chairs: number, over: Partial<AgendaSnapshot> = {}, minutes = 30): string[] {
  return bookableSlots({
    candidates: probar.map((h) => ({ startUtc: new Date(at(h)).toISOString(), endUtc: "" })),
    open: [span("09:00", "18:00")],
    snapshot: { members: team(chairs), sessions: [], blocks: [], providers: null, ...over },
    durationMinutes: minutes,
    target: {},
    now: new Date(at("08:00")),
    minNoticeHours: 0,
    timezone: "UTC",
  }).map((s) => s.startUtc.slice(11, 16));
}

describe("una sola silla", () => {
  it("una cita ocupa su duración real, y la siguiente puede empezar justo al terminar", () => {
    const sessions = [session("10:00", "11:00")];
    expect(libres(["09:30", "10:00", "10:30", "11:00"], 0, { sessions })).toEqual(["09:30", "11:00"]);
  });
});

describe("varias sillas", () => {
  const tres = (n: number) => Array.from({ length: n }, (_, i) => session("10:00", "10:30", i));

  it("con 3 sillas, 2 citas a la misma hora todavía dejan hueco y la tercera llena la franja", () => {
    expect(libres(["10:00"], 3, { sessions: tres(2) })).toEqual(["10:00"]);
    expect(libres(["10:00", "10:30"], 3, { sessions: tres(3) })).toEqual(["10:30"]);
  });

  it("solo está lleno el tramo donde coinciden las 3, aunque empiecen a distinta hora", () => {
    const sessions = [session("10:00", "10:30"), session("10:15", "10:45"), session("10:20", "10:50")];
    expect(libres(["10:10", "10:20", "10:30"], 3, { sessions }, 10)).toEqual(["10:10", "10:30"]);
  });

  it("una cita larga cuenta por TODA su duración (no solo en su hora de inicio)", () => {
    const sessions = [session("10:00", "11:00"), session("10:30", "11:00", 1), session("10:30", "11:00", 2)];
    expect(libres(["10:00", "10:30"], 3, { sessions })).toEqual(["10:00"]);
  });
});

describe("bloqueos", () => {
  const blocks = [span("15:00", "16:00")];

  it("ocupa su intervalo completo aunque haya 3 sillas libres", () => {
    expect(libres(["14:30", "15:00", "15:30", "16:00"], 3, { blocks })).toEqual(["14:30", "16:00"]);
  });

  it("no cuenta como «una cita más»: no ayuda a llenar las sillas", () => {
    const sessions = [session("10:00", "10:30", 0), session("10:00", "10:30", 1)];
    expect(libres(["10:00"], 3, { sessions, blocks })).toEqual(["10:00"]);
  });
});
