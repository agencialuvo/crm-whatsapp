import { describe, expect, it } from "vitest";
import { eventTypeCreateSchema, eventTypePatchSchema } from "@/lib/event-types";
import { eventHoursIssue, hasOpenDay, hoursSummary, intersectHours, normalizeEventHours } from "@/lib/event-hours";
import { openIntervals } from "@/server/agenda/availability";

const business = {
  mon: [{ start: "09:00", end: "18:00" }],
  tue: [{ start: "09:00", end: "18:00" }],
  wed: [{ start: "09:00", end: "18:00" }],
  sat: [{ start: "10:00", end: "14:00" }],
};

describe("días y horarios propios del evento (Paso C)", () => {
  it("sin horario propio el evento usa el del negocio tal cual", () => {
    expect(intersectHours(business, null)).toBe(business);
    expect(intersectHours(business, undefined)).toBe(business);
  });

  it("con horario propio solo abre lo que el negocio también abre", () => {
    const own = {
      mon: [{ start: "08:00", end: "12:00" }], // el negocio abre 9:00 → 9:00–12:00
      tue: [{ start: "15:00", end: "20:00" }], // 15:00–18:00
      thu: [{ start: "09:00", end: "18:00" }], // el negocio cierra los jueves → nada
      sat: [{ start: "09:00", end: "11:00" }, { start: "13:00", end: "16:00" }], // 10–11 y 13–14
    };
    expect(intersectHours(business, own)).toEqual({
      mon: [{ start: "09:00", end: "12:00" }],
      tue: [{ start: "15:00", end: "18:00" }],
      sat: [{ start: "10:00", end: "11:00" }, { start: "13:00", end: "14:00" }],
    });
  });

  it("detecta cuando no queda ningún día reservable", () => {
    expect(hasOpenDay(intersectHours(business, { sun: [{ start: "09:00", end: "10:00" }] }))).toBe(false);
  });

  it("el motor solo abre los días del evento (lunes y miércoles de un rango)", () => {
    const eff = intersectHours(business, { mon: [{ start: "09:00", end: "12:00" }], wed: [{ start: "14:00", end: "18:00" }] });
    // 2026-05-04 lunes … 2026-05-10 domingo
    const open = openIntervals({ weeklyHours: eff, timezone: "America/Lima" }, "2026-05-04", "2026-05-10");
    expect(open).toHaveLength(2);
    expect(new Date(open[0]!.startMs).toISOString()).toBe("2026-05-04T14:00:00.000Z"); // 9:00 en Lima (UTC−5)
    expect(new Date(open[1]!.endMs).toISOString()).toBe("2026-05-06T23:00:00.000Z"); // 18:00 en Lima
  });

  it("normaliza: une solapes, descarta lo inválido y un horario vacío es «usar el del negocio»", () => {
    expect(
      normalizeEventHours({ mon: [{ start: "13:00", end: "15:00" }, { start: "09:00", end: "14:00" }, { start: "18:00", end: "09:00" }], tue: [] })
    ).toEqual({ mon: [{ start: "09:00", end: "15:00" }] });
    expect(normalizeEventHours({ mon: [] })).toBeNull();
    expect(normalizeEventHours(null)).toBeNull();
  });

  it("explica por qué un horario escrito a mano no vale", () => {
    expect(eventHoursIssue(null)).toBeNull();
    expect(eventHoursIssue({ mon: [{ start: "09:00", end: "12:00" }] })).toBeNull();
    expect(eventHoursIssue({})).toMatch(/al menos un día/);
    expect(eventHoursIssue({ mon: [{ start: "12:00", end: "09:00" }] })).toMatch(/Lunes/);
    expect(eventHoursIssue({ mon: [{ start: "09:00", end: "12:00" }, { start: "11:00", end: "13:00" }] })).toMatch(/solapar/);
    expect(eventHoursIssue({ foo: [] })).toMatch(/no existe/);
  });

  it("resume el horario en 12 h", () => {
    expect(hoursSummary({ mon: [{ start: "09:00", end: "13:00" }], fri: [{ start: "15:30", end: "18:00" }] })).toBe(
      "lun 9:00 a.m.–1:00 p.m. · vie 3:30 p.m.–6:00 p.m."
    );
    expect(hoursSummary(null)).toBeNull();
  });

  it("el esquema acepta horario propio, null y nada; rechaza franjas inválidas", () => {
    const base = { name: "Consulta" };
    expect(eventTypeCreateSchema.safeParse(base).success).toBe(true);
    expect(eventTypeCreateSchema.safeParse({ ...base, customHours: null }).success).toBe(true);
    const ok = eventTypeCreateSchema.safeParse({ ...base, customHours: { mon: [{ start: "09:00", end: "12:00" }] } });
    expect(ok.success && ok.data.customHours).toEqual({ mon: [{ start: "09:00", end: "12:00" }] });
    expect(eventTypeCreateSchema.safeParse({ ...base, customHours: { mon: [{ start: "12:00", end: "09:00" }] } }).success).toBe(false);
    expect(eventTypePatchSchema.safeParse({ customHours: null }).success).toBe(true);
  });
});
