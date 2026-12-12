import { describe, expect, it } from "vitest";
import { estadoDeEspacio, nivelDeEspacio } from "@/server/medios/espacio";

describe("espacio del volumen de adjuntos", () => {
  it("niveles: ok bajo 80, atención desde 80, crítico desde 90", () => {
    expect(nivelDeEspacio(0)).toBe("ok");
    expect(nivelDeEspacio(79.9)).toBe("ok");
    expect(nivelDeEspacio(80)).toBe("atencion");
    expect(nivelDeEspacio(89.9)).toBe("atencion");
    expect(nivelDeEspacio(90)).toBe("critico");
    expect(nivelDeEspacio(100)).toBe("critico");
  });

  it("calcula el porcentaje usado a partir del total y lo libre", () => {
    const e = estadoDeEspacio(1000, 150)!;
    expect(e.usadoPct).toBe(85);
    expect(e.nivel).toBe("atencion");
    expect(estadoDeEspacio(1000, 1000)!.nivel).toBe("ok");
    expect(estadoDeEspacio(1000, 50)!.nivel).toBe("critico");
  });

  it("acota lo libre y rechaza datos inservibles", () => {
    expect(estadoDeEspacio(1000, 5000)!.usadoPct).toBe(0);
    expect(estadoDeEspacio(1000, -5)!.usadoPct).toBe(100);
    expect(estadoDeEspacio(0, 0)).toBeNull();
    expect(estadoDeEspacio(Number.NaN, 1)).toBeNull();
  });
});
