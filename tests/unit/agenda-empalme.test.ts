import { describe, expect, it } from "vitest";
import { diagnoseSlot, offerCandidates, type AgendaSnapshot } from "@/server/agenda/availability";

/** Horas ofrecidas (encadenadas) y diagnóstico de rechazo. Puro: sin BD ni reloj real. */

const t = (iso: string) => Date.parse(iso);
const vacio: AgendaSnapshot = { members: [], sessions: [], blocks: [], providers: null };

describe("offerCandidates", () => {
  // 2026-12-10 es jueves; Lima es UTC-5: 9:00–12:00 = 14:00Z–17:00Z.
  const settings = { weeklyHours: { thu: [{ start: "09:00", end: "12:00" }] }, timezone: "America/Lima", bufferMinutes: 0 };
  const horas = (over: Partial<Parameters<typeof offerCandidates>[0]> = {}) =>
    offerCandidates({
      settings,
      fromISO: "2026-12-10",
      toISO: "2026-12-10",
      snapshot: vacio,
      durationMinutes: 40,
      target: {},
      ...over,
    }).map((s) => s.startUtc.slice(11, 16));
  const cita = (id: string, from: string, to: string, staffId: string | null = null) => ({
    id,
    staffId,
    startMs: t(`2026-12-10T${from}:00Z`),
    endMs: t(`2026-12-10T${to}:00Z`),
  });

  it("encadena desde la apertura y añade la que termina justo al cierre", () => {
    expect(horas()).toEqual(["14:00", "14:40", "15:20", "16:00", "16:20"]);
  });

  it("el respiro va solo entre citas: nada de margen tras la apertura, el cierre o un bloqueo", () => {
    const conRespiro = { ...settings, bufferMinutes: 10 };
    const bloqueo = { ...vacio, blocks: [{ startMs: t("2026-12-10T15:00:00Z"), endMs: t("2026-12-10T16:00:00Z") }] };
    expect(horas({ settings: conRespiro, snapshot: bloqueo })).toEqual(["14:00", "14:20", "16:00", "16:20"]);
    const ocupado = { ...vacio, sessions: [cita("b1", "15:00", "16:00")] };
    expect(horas({ settings: conRespiro, snapshot: ocupado })).toEqual(["14:00", "14:10", "16:10", "16:20"]);
  });

  it("aprovecha el resto justo antes y justo después de una cita", () => {
    const snapshot = { ...vacio, sessions: [cita("b1", "14:40", "15:20")] };
    expect(horas({ snapshot, durationMinutes: 20 })).toEqual(expect.arrayContaining(["14:20", "15:20", "16:40"]));
  });

  it("la cita que se está moviendo no estorba", () => {
    const snapshot = { ...vacio, sessions: [cita("b1", "14:00", "17:00")] };
    expect(horas({ snapshot })).toEqual([]);
    expect(horas({ snapshot, excludeBookingId: "b1" })).toHaveLength(5);
  });

  it("cada profesional encadena desde el inicio de su turno", () => {
    const luis = {
      id: "luis",
      acceptsBookings: true,
      createdAtMs: 0,
      shifts: new Map([[4, { isOff: false, startTime: "10:15", endTime: "12:00" }]]),
    };
    expect(horas({ snapshot: { ...vacio, members: [luis] } })).toEqual(["15:15", "15:55", "16:20"]);
  });
});

describe("diagnoseSlot", () => {
  const TZ = "America/Lima"; // UTC-5
  const open = [{ startMs: t("2026-12-10T14:00:00Z"), endMs: t("2026-12-10T23:00:00Z") }]; // 9:00 a.m.–6:00 p.m.
  const call = (over: Partial<Parameters<typeof diagnoseSlot>[0]> = {}) =>
    diagnoseSlot({
      startMs: t("2026-12-10T16:00:00Z"),
      durationMinutes: 30,
      open,
      snapshot: vacio,
      target: {},
      now: new Date("2026-12-09T12:00:00Z"),
      minNoticeHours: 2,
      bufferMinutes: 0,
      timezone: TZ,
      staffNames: new Map(),
      ...over,
    });

  it("un horario libre no tiene rechazo", () => {
    expect(call()).toBeNull();
  });

  it("hora pasada y aviso mínimo", () => {
    expect(call({ now: new Date("2026-12-10T17:00:00Z") })?.code).toBe("slot_past");
    expect(call({ now: new Date("2026-12-10T15:00:00Z") })?.code).toBe("slot_notice");
  });

  it("fuera del horario del negocio", () => {
    expect(call({ startMs: t("2026-12-10T12:00:00Z") })?.code).toBe("slot_closed");
  });

  it("la cita no cabe antes del cierre y el mensaje dice la hora de cierre en 12 h", () => {
    const r = call({ startMs: t("2026-12-10T22:30:00Z"), durationMinutes: 60, itemName: "El corte" });
    expect(r?.code).toBe("slot_too_short");
    expect(r?.message).toContain("6:00 p.m.");
    expect(r?.message).toContain("El corte dura 60 min");
  });

  it("bloqueo del negocio", () => {
    const snapshot = { ...vacio, blocks: [{ startMs: t("2026-12-10T15:45:00Z"), endMs: t("2026-12-10T16:15:00Z") }] };
    expect(call({ snapshot })?.code).toBe("slot_blocked");
  });

  it("sin equipo, otra cita encima llena el cupo", () => {
    const snapshot = { ...vacio, sessions: [{ id: "b1", staffId: null, startMs: t("2026-12-10T16:00:00Z"), endMs: t("2026-12-10T16:30:00Z") }] };
    expect(call({ snapshot })?.code).toBe("slot_full");
  });

  it("el respiro: pegado a otra cita no cabe con respiro, y con 0 sí", () => {
    const snapshot = { ...vacio, sessions: [{ id: "b1", staffId: null, startMs: t("2026-12-10T15:30:00Z"), endMs: t("2026-12-10T16:00:00Z") }] };
    expect(call({ snapshot, bufferMinutes: 10 })?.code).toBe("slot_buffer");
    expect(call({ snapshot, bufferMinutes: 0 })).toBeNull();
  });
});
