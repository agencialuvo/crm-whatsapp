import { describe, expect, it } from "vitest";
import { msAt, parseTimeInput, snapStart, yOf } from "@/lib/salon/board-layout";
import { diagnoseSlot, type AgendaSnapshot } from "@/server/agenda/availability";

/** El tablero por tiempo real: empalme, clic ajustado a 5 min y hora escrita a mano. Puro: sin BD ni reloj. */

// 2026-12-10 es jueves; Lima es UTC−5: 9:00–12:00 = 14:00Z–17:00Z. «10:00 local» = 15:00Z.
const t = (hhmm: string) => Date.parse(`2026-12-10T${hhmm}:00Z`);
const hora = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const MIN = 60_000;

describe("empalme: 10:45 tras una cita de 10:00 a 10:45", () => {
  const snapshot: AgendaSnapshot = {
    members: [],
    sessions: [{ id: "b1", staffId: null, startMs: t("15:00"), endMs: t("15:45") }],
    blocks: [],
    providers: null,
  };
  const motivo = (hhmm: string, over: Partial<Parameters<typeof diagnoseSlot>[0]> = {}) =>
    diagnoseSlot({
      startMs: t(hhmm),
      durationMinutes: 45,
      open: [{ startMs: t("14:00"), endMs: t("23:00") }],
      snapshot,
      target: {},
      now: new Date(t("12:00")),
      minNoticeHours: 0,
      bufferMinutes: 0,
      timezone: "America/Lima",
      staffNames: new Map(),
      ...over,
    });

  it("el motor acepta las 10:45 y rechaza las 10:40", () => {
    expect(motivo("15:45")).toBeNull();
    expect(motivo("15:40")).not.toBeNull();
  });

  it("el motivo de cierre no termina en doble punto", () => {
    const out = motivo("22:30");
    expect(out?.code).toBe("slot_too_short");
    expect(out?.message).toContain("el negocio cierra a las 6:00 p.m. Elige");
    expect(out?.message).not.toContain("..");
  });

  const clic = (hhmm: string, bufferMin = 0, mode: "click" | "drag" = "click") =>
    hora(snapStart({ ms: t(hhmm), ends: [t("15:45")], bufferMs: bufferMin * MIN, mode }));

  it("un clic justo debajo se pega al final de la cita", () => {
    expect(clic("15:47")).toBe("15:45");
    expect(clic("15:58")).toBe("15:45");
  });

  it("con respiro se pega al final más el respiro", () => {
    expect(clic("15:47", 10)).toBe("15:55");
  });

  it("lejos de una cita solo ajusta a 5 minutos", () => {
    expect(clic("16:23")).toBe("16:20");
    expect(clic("16:23", 0, "drag")).toBe("16:25");
  });

  it("al arrastrar el imán es más corto: la hora elegida manda", () => {
    expect(clic("15:50", 0, "drag")).toBe("15:45");
    expect(clic("15:58", 0, "drag")).toBe("16:00");
  });
});

describe("posición en el tablero", () => {
  // Dos filas de 30 min con un tramo cerrado entre ellas.
  const rows = [
    { startMs: t("14:00"), endMs: t("14:30") },
    { startMs: t("16:00"), endMs: t("16:30") },
  ];
  it("instante y píxel son inversos, y el tramo cerrado no ocupa sitio", () => {
    expect(hora(msAt(rows, yOf(rows, t("14:15"))))).toBe("14:15");
    expect(hora(msAt(rows, yOf(rows, t("16:10"))))).toBe("16:10");
    expect(yOf(rows, t("15:00"))).toBe(yOf(rows, t("16:00")));
  });
});

describe("hora escrita a mano", () => {
  const h = (hh: number, mm = 0) => hh * 60 + mm;
  it.each([
    ["1045", h(10, 45)],
    ["945", h(9, 45)],
    ["10:45", h(10, 45)],
    ["2 pm", h(14)],
    ["3:30 p. m.", h(15, 30)],
    ["16:05", h(16, 5)],
    ["3", h(15)],
  ])("«%s»", (texto, esperado) => expect(parseTimeInput(texto)[0]).toBe(esperado));

  it.each(["", "hola", "25:00", "10:75", "13 pm"])("«%s» no es una hora", (texto) => {
    expect(parseTimeInput(texto)).toEqual([]);
  });
});
