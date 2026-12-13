import { describe, expect, it } from "vitest";
import { bookableSlots, openIntervals } from "@/server/agenda/availability";
import {
  DEFAULT_CALENDAR_SETTINGS,
  normalizeWeeklyHours,
  type CalendarSettings,
} from "@/server/agenda/settings";
import { daysWithAgenda, spreadByDay } from "@/server/agenda/spread";
import { huecosLibres } from "./helpers/agenda-libres";

/** 015 — El motor: horario − ocupado, con aviso mínimo. Sin BD ni reloj real. */

const MX = "America/Mexico_City";

function settings(over: Partial<CalendarSettings> = {}): CalendarSettings {
  return { ...DEFAULT_CALENDAR_SETTINGS, ...over };
}

const span = (from: string, to: string) => ({
  startMs: Date.parse(`2026-08-05T${from}:00.000Z`),
  endMs: Date.parse(`2026-08-05T${to}:00.000Z`),
});

describe("horas ofrecidas con la agenda vacía", () => {
  const antes = new Date("2026-08-01T00:00:00.000Z");

  it("solo hay horas en los días con horario (L-V por defecto)", () => {
    // 2026-08-08 es sábado; 2026-08-10 lunes.
    const slots = huecosLibres(settings(), "2026-08-08", "2026-08-10", antes);
    expect(new Set(slots.map((s) => s.startUtc.slice(0, 10)))).toEqual(new Set(["2026-08-10"]));
  });

  it("respeta la duración pedida", () => {
    const de = (slotMinutes: number) => huecosLibres(settings({ slotMinutes }), "2026-08-05", "2026-08-05", antes);
    // 09:00-18:00 ⇒ 18 citas de 30 min seguidas, 9 de 60.
    expect(de(30)).toHaveLength(18);
    expect(de(60)).toHaveLength(9);
  });

  it("un horario vacío no genera nada (negocio sin configurar días)", () => {
    expect(huecosLibres(settings({ weeklyHours: {} }), "2026-08-03", "2026-08-07", antes)).toEqual([]);
  });
});

describe("lo que se descarta de las horas ofrecidas", () => {
  const medianoche = new Date("2026-08-05T00:00:00.000Z");
  const dia = (now: Date, over: Parameters<typeof huecosLibres>[4] = {}, minNoticeHours = 0) =>
    huecosLibres(settings({ minNoticeHours }), "2026-08-05", "2026-08-05", now, over);

  it("descarta lo que no cumple el aviso mínimo", () => {
    // "Ahora" son las 09:00 locales del mismo día, con 2 h de aviso ⇒ el
    // primer hueco ofrecible es a las 11:00 locales (17:00Z).
    const free = dia(new Date("2026-08-05T15:00:00.000Z"), {}, 2);
    expect(free[0]!.startUtc).toBe("2026-08-05T17:00:00.000Z");
  });

  it("sin aviso mínimo ofrece desde el instante actual", () => {
    const free = dia(new Date("2026-08-05T15:00:00.000Z"));
    expect(free[0]!.startUtc).toBe("2026-08-05T15:00:00.000Z");
  });

  it("una cita ocupada retira su hueco y solo ese", () => {
    const sessions = [{ id: "b1", staffId: null, ...span("16:00", "16:30") }];
    const inicios = dia(medianoche, { sessions }).map((s) => s.startUtc);
    expect(inicios).not.toContain("2026-08-05T16:00:00.000Z");
    expect(inicios).toContain("2026-08-05T16:30:00.000Z");
    expect(inicios).toContain("2026-08-05T15:30:00.000Z");
  });

  it("un bloqueo largo retira todos los huecos que toca", () => {
    // 2 h ⇒ 4 citas de 30
    expect(dia(medianoche, { blocks: [span("15:00", "17:00")] })).toHaveLength(dia(medianoche).length - 4);
  });

  it("devuelve los huecos ordenados y etiquetados", () => {
    const s = settings();
    const libres = bookableSlots({
      candidates: ["16:00", "15:00", "15:30"].map((h) => ({ startUtc: `2026-08-05T${h}:00.000Z`, endUtc: "" })),
      open: openIntervals(s, "2026-08-05", "2026-08-05"),
      snapshot: { members: [], sessions: [], blocks: [], providers: null },
      durationMinutes: 30,
      target: {},
      now: medianoche,
      minNoticeHours: 0,
      timezone: s.timezone,
    });
    expect(libres.map((x) => x.startUtc.slice(11, 16))).toEqual(["15:00", "15:30", "16:00"]);
    expect(libres[0]!.label).toContain("9:00 a.m.");
  });

  it("agenda llena ⇒ lista vacía, no error", () => {
    expect(dia(medianoche, { blocks: [span("15:00", "23:59")] })).toEqual([]);
  });
});

/**
 * Sin reparto, los primeros huecos se los come el día de hoy y quien ofrece se
 * queda sin nada que decir cuando el lead pide otro día.
 */
describe("spreadByDay", () => {
  // 14:00Z son las 08:00 en México: "hoy" es el miércoles 5, no la víspera.
  // (Con 00:00Z el día local del negocio sería todavía el 4 — el motor decide
  // el día en la zona del negocio, no en la del servidor.)
  const now = new Date("2026-08-05T14:00:00.000Z");
  // Mié 5 a vie 7 de agosto, 09:00-18:00, citas de 30 ⇒ 18 huecos por día.
  const libres = huecosLibres(settings({ minNoticeHours: 0 }), "2026-08-05", "2026-08-07", now);

  it("toma como mucho `perDay` de cada día, en vez de los N más próximos", () => {
    const spread = spreadByDay(libres, {
      timezone: MX,
      limit: 12,
      perDay: 3,
      now,
    });
    expect(spread).toHaveLength(9); // 3 días × 3
    expect(daysWithAgenda(spread)).toEqual([
      "2026-08-05",
      "2026-08-06",
      "2026-08-07",
    ]);
  });

  it("el límite corta el total sin romper el reparto", () => {
    const spread = spreadByDay(libres, {
      timezone: MX,
      limit: 4,
      perDay: 3,
      now,
    });
    expect(spread).toHaveLength(4);
    // 3 del primer día + 1 del segundo: el límite no se come la variedad.
    expect(daysWithAgenda(spread)).toEqual(["2026-08-05", "2026-08-06"]);
  });

  it("cada hueco viaja con su día EN PALABRAS y su hora", () => {
    const spread = spreadByDay(libres, {
      timezone: MX,
      limit: 3,
      perDay: 1,
      now,
    });
    expect(spread[0]!.dayLabel).toMatch(/^hoy /);
    expect(spread[1]!.dayLabel).toMatch(/^mañana /);
    expect(spread[0]!.time).toBe("9:00 a.m.");
  });

  it("sin huecos no inventa días", () => {
    expect(
      spreadByDay([], { timezone: MX, limit: 12, perDay: 3, now })
    ).toEqual([]);
  });
});

describe("normalizeWeeklyHours", () => {
  it("descarta intervalos inválidos sin tumbar el resto del horario", () => {
    const out = normalizeWeeklyHours({
      mon: [
        { start: "09:00", end: "18:00" },
        { start: "20:00", end: "19:00" }, // fin antes del inicio
        { start: "9:00", end: "18:00" }, // formato inválido
      ],
      tue: [],
    });
    expect(out.mon).toEqual([{ start: "09:00", end: "18:00" }]);
    expect(out.tue).toBeUndefined(); // día sin franjas válidas = cerrado
  });

  it("ordena las franjas por hora de inicio", () => {
    const out = normalizeWeeklyHours({
      wed: [
        { start: "16:00", end: "18:00" },
        { start: "09:00", end: "13:00" },
      ],
    });
    expect(out.wed?.[0]?.start).toBe("09:00");
  });
});
