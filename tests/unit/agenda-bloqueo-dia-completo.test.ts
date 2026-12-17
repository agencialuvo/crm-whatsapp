import { describe, expect, it } from "vitest";
import { fullDayBlock } from "@/lib/time/calendar";
import { DEFAULT_CALENDAR_SETTINGS, type CalendarSettings } from "@/server/agenda/settings";
import { huecosLibres } from "./helpers/agenda-libres";

const TZ = "America/Lima";
// 1 dic 2026: todas las fechas de abajo quedan en el futuro.
const NOW = new Date("2026-12-01T15:00:00.000Z");

const TODA_LA_SEMANA: CalendarSettings["weeklyHours"] = {
  mon: [{ start: "09:00", end: "18:00" }],
  tue: [{ start: "09:00", end: "18:00" }],
  wed: [{ start: "09:00", end: "18:00" }],
  thu: [{ start: "09:00", end: "18:00" }],
  fri: [{ start: "09:00", end: "18:00" }],
  sat: [{ start: "09:00", end: "18:00" }],
  sun: [{ start: "09:00", end: "18:00" }],
};

const SETTINGS: CalendarSettings = {
  ...DEFAULT_CALENDAR_SETTINGS,
  weeklyHours: TODA_LA_SEMANA,
  minNoticeHours: 0,
  maxDaysAhead: 60,
  timezone: TZ,
};

/** Lo que el motor ofrece de `from` a `to` con esos días bloqueados enteros. */
function libres(from: string, to: string, bloqueados: string[]) {
  const blocks = bloqueados.map((day) => {
    const b = fullDayBlock(day, TZ)!;
    const startMs = Date.parse(b.startUtc);
    return { startMs, endMs: startMs + b.durationMinutes * 60_000 };
  });
  return huecosLibres(SETTINGS, from, to, NOW, { blocks });
}

describe("fullDayBlock: un día completo del negocio", () => {
  it("en Lima dura 24 h, de su medianoche (UTC-5) a la siguiente", () => {
    expect(fullDayBlock("2026-12-25", TZ)).toEqual({ startUtc: "2026-12-25T05:00:00.000Z", durationMinutes: 1440 });
    expect(fullDayBlock("2027-01-01", TZ)).toEqual({ startUtc: "2027-01-01T05:00:00.000Z", durationMinutes: 1440 });
  });

  it("en una zona con cambio de hora dura lo que realmente dura ese día", () => {
    expect(fullDayBlock("2026-03-08", "America/New_York")?.durationMinutes).toBe(1380);
    expect(fullDayBlock("2026-11-01", "America/New_York")?.durationMinutes).toBe(1500);
  });

  it("rechaza un día que no existe", () => {
    expect(fullDayBlock("2026-02-30", TZ)).toBeNull();
    expect(fullDayBlock("25/12/2026", TZ)).toBeNull();
  });
});

describe("bloqueo de día completo y el motor de disponibilidad", () => {
  const diaDe = (slots: { startUtc: string }[]) =>
    new Set(slots.map((s) => new Date(Date.parse(s.startUtc) - 5 * 3_600_000).toISOString().slice(0, 10)));

  it("sin bloqueo, el 25 de diciembre ofrece horas", () => {
    expect(diaDe(libres("2026-12-24", "2026-12-26", [])).has("2026-12-25")).toBe(true);
  });

  it("con el 25 de diciembre y el 1 de enero bloqueados no se ofrece ni una hora esos días", () => {
    const dias = diaDe(libres("2026-12-24", "2027-01-02", ["2026-12-25", "2027-01-01"]));
    expect(dias.has("2026-12-25")).toBe(false);
    expect(dias.has("2027-01-01")).toBe(false);
  });

  it("los días vecinos al bloqueo siguen con disponibilidad", () => {
    const dias = diaDe(libres("2026-12-24", "2027-01-02", ["2026-12-25", "2027-01-01"]));
    expect(dias.has("2026-12-24")).toBe(true);
    expect(dias.has("2026-12-26")).toBe(true);
    expect(dias.has("2027-01-02")).toBe(true);
  });
});
