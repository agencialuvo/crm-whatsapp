import { describe, expect, it } from "vitest";
import { format12h, hhmmTo12h } from "@/lib/time/slots";

describe("hhmmTo12h", () => {
  it("convierte con a.m./p.m. y sin cero a la izquierda", () => {
    expect(hhmmTo12h("00:00")).toBe("12:00 a.m.");
    expect(hhmmTo12h("09:05")).toBe("9:05 a.m.");
    expect(hhmmTo12h("12:00")).toBe("12:00 p.m.");
    expect(hhmmTo12h("12:30")).toBe("12:30 p.m.");
    expect(hhmmTo12h("13:00")).toBe("1:00 p.m.");
    expect(hhmmTo12h("23:59")).toBe("11:59 p.m.");
  });

  it("lo que no es HH:mm se devuelve tal cual", () => {
    expect(hhmmTo12h("25:00")).toBe("25:00");
    expect(hhmmTo12h("mañana")).toBe("mañana");
    expect(hhmmTo12h("9:75")).toBe("9:75");
  });
});

describe("format12h", () => {
  it("usa la hora de pared de la zona del negocio", () => {
    expect(format12h("2026-12-10T15:00:00.000Z", "America/Lima")).toBe("10:00 a.m.");
    expect(format12h(new Date("2026-12-10T03:30:00.000Z"), "America/Lima")).toBe("10:30 p.m.");
    expect(format12h("2026-12-10T15:00:00.000Z", "Europe/Madrid")).toBe("4:00 p.m.");
  });

  it("una fecha inválida da cadena vacía", () => {
    expect(format12h("no es fecha", "America/Lima")).toBe("");
  });
});
