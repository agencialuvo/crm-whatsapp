import { describe, expect, it } from "vitest";
import { diagnoseSlot, followOnCandidates, type AgendaSnapshot } from "@/server/agenda/availability";

/** Empalme tras citas/bloqueos con respiro y diagnóstico de rechazo. Puro: sin BD ni reloj real. */

const MIN = 60_000;
const t = (iso: string) => Date.parse(iso);
const vacio: AgendaSnapshot = { members: [], sessions: [], blocks: [], providers: null };

describe("followOnCandidates", () => {
  const base = { staffId: null, durationMinutes: 35, fromMs: t("2026-12-10T14:00:00Z"), toMs: t("2026-12-10T23:00:00Z"), existing: new Set<string>() };

  it("propone el instante en que termina una cita más el respiro, redondeado hacia arriba a 5 min", () => {
    const snapshot = { ...vacio, sessions: [{ id: "b1", staffId: null, startMs: t("2026-12-10T15:00:00Z"), endMs: t("2026-12-10T15:37:00Z") }] };
    const out = followOnCandidates({ ...base, snapshot, bufferMinutes: 10 });
    expect(out.map((s) => s.startUtc)).toEqual(["2026-12-10T15:50:00.000Z"]);
    expect(Date.parse(out[0]!.endUtc) - Date.parse(out[0]!.startUtc)).toBe(35 * MIN);
  });

  it("también tras un bloqueo, y sin respiro cae justo al terminar", () => {
    const snapshot = { ...vacio, blocks: [{ startMs: t("2026-12-10T16:00:00Z"), endMs: t("2026-12-10T17:00:00Z") }] };
    const out = followOnCandidates({ ...base, snapshot, bufferMinutes: 0 });
    expect(out.map((s) => s.startUtc)).toEqual(["2026-12-10T17:00:00.000Z"]);
  });

  it("no repite lo que ya está en la cuadrícula ni lo que cae fuera de la ventana", () => {
    const snapshot = { ...vacio, sessions: [{ id: "b1", staffId: null, startMs: t("2026-12-10T15:00:00Z"), endMs: t("2026-12-10T15:30:00Z") }, { id: "b2", staffId: null, startMs: t("2026-12-10T22:30:00Z"), endMs: t("2026-12-10T23:30:00Z") }] };
    const out = followOnCandidates({ ...base, snapshot, bufferMinutes: 0, existing: new Set(["2026-12-10T15:30:00.000Z"]) });
    expect(out).toEqual([]);
  });

  it("solo cuentan las citas relevantes: con un profesional pedido, las de otro no", () => {
    const snapshot = { ...vacio, sessions: [{ id: "b1", staffId: "ana", startMs: t("2026-12-10T15:00:00Z"), endMs: t("2026-12-10T15:40:00Z") }] };
    expect(followOnCandidates({ ...base, snapshot, bufferMinutes: 0, staffId: "luis" })).toEqual([]);
    expect(followOnCandidates({ ...base, snapshot, bufferMinutes: 0, staffId: "ana" })).toHaveLength(1);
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
