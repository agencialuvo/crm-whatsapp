import { describe, expect, it } from "vitest";
import { eventTypeCreateSchema, eventTypePatchSchema } from "@/lib/event-types";
import {
  canGoNext,
  canGoPrev,
  firstAvailableDay,
  monthGrid,
  monthKeyOf,
  monthRange,
  monthTitle,
  safeCoverUrl,
  shiftMonth,
} from "@/lib/booking-calendar";

describe("calendario mensual público (Paso B)", () => {
  it("navega entre meses sin correr el año", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(monthKeyOf("2026-05-14")).toBe("2026-05");
    expect(monthTitle("2026-05")).toBe("mayo de 2026");
  });

  it("la cuadrícula va de lunes a domingo y rellena con vacíos", () => {
    // Mayo de 2026 empieza en viernes: 4 casillas vacías antes del 1.
    const weeks = monthGrid("2026-05", "2026-05-01", "2026-07-01", new Set());
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks[0]!.slice(0, 4)).toEqual([null, null, null, null]);
    expect(weeks[0]![4]).toMatchObject({ date: "2026-05-01", day: 1 });
    const all = weeks.flat().filter(Boolean);
    expect(all).toHaveLength(31);
  });

  it("marca disponible, sin horarios, pasado y fuera de ventana", () => {
    const grid = monthGrid("2026-05", "2026-05-10", "2026-05-20", new Set(["2026-05-12", "2026-05-25"]));
    const by = Object.fromEntries(grid.flat().filter(Boolean).map((c) => [c!.date, c!.state]));
    expect(by["2026-05-09"]).toBe("past");
    expect(by["2026-05-10"]).toBe("none"); // hoy, sin horarios
    expect(by["2026-05-12"]).toBe("available");
    expect(by["2026-05-21"]).toBe("closed"); // más allá de la ventana máxima
    expect(by["2026-05-25"]).toBe("closed"); // aunque haya horarios, la ventana manda
  });

  it("no deja navegar al pasado ni más allá de la ventana", () => {
    expect(canGoPrev("2026-05", "2026-05-10")).toBe(false);
    expect(canGoPrev("2026-06", "2026-05-10")).toBe(true);
    expect(canGoNext("2026-05", "2026-05-20")).toBe(false);
    expect(canGoNext("2026-05", "2026-06-02")).toBe(true);
  });

  it("recorta el rango de consulta de un mes a la ventana", () => {
    expect(monthRange("2026-05", "2026-05-10", "2026-07-01")).toEqual({ from: "2026-05-10", to: "2026-05-31" });
    expect(monthRange("2026-06", "2026-05-10", "2026-06-15")).toEqual({ from: "2026-06-01", to: "2026-06-15" });
    expect(monthRange("2026-08", "2026-05-10", "2026-06-15")).toBeNull();
    expect(monthRange("2026-04", "2026-05-10", "2026-06-15")).toBeNull();
  });

  it("abre en el primer día con horarios", () => {
    expect(firstAvailableDay(["2026-06-03", "2026-05-28", "2026-07-01"])).toBe("2026-05-28");
    expect(firstAvailableDay([])).toBeNull();
  });
});

describe("portada del evento (Paso B)", () => {
  it("solo pinta URLs relativas o http(s)", () => {
    expect(safeCoverUrl("/api/medios/med_1/archivo")).toBe("/api/medios/med_1/archivo");
    expect(safeCoverUrl("https://cdn.ejemplo.com/a.jpg")).toBe("https://cdn.ejemplo.com/a.jpg");
    expect(safeCoverUrl("javascript:alert(1)")).toBeNull();
    expect(safeCoverUrl("data:text/html;base64,AAAA")).toBeNull();
    expect(safeCoverUrl("//evil.example/x.png")).toBeNull();
    expect(safeCoverUrl("   ")).toBeNull();
    expect(safeCoverUrl(null)).toBeNull();
  });

  it("el esquema acepta portada, null (quitarla) o nada, y rechaza lo que no es un id", () => {
    const base = { name: "Consulta" };
    expect(eventTypeCreateSchema.safeParse(base).success).toBe(true);
    expect(eventTypeCreateSchema.safeParse({ ...base, coverMediaId: "med_abc" }).success).toBe(true);
    expect(eventTypeCreateSchema.safeParse({ ...base, coverMediaId: null }).success).toBe(true);
    expect(eventTypeCreateSchema.safeParse({ ...base, coverMediaId: "" }).success).toBe(false);
    expect(eventTypePatchSchema.safeParse({ coverMediaId: null }).success).toBe(true);
    expect(eventTypePatchSchema.safeParse({ coverMediaId: 12 }).success).toBe(false);
  });
});
