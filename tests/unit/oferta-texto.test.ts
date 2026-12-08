import { describe, expect, it } from "vitest";
import { armarListaHorarios, limpiarIntroOferta, redactarOferta, unirConY } from "@/lib/agent/oferta-texto";

const h = (dayIso: string, dayLabel: string, time: string) => ({ dayIso, dayLabel, time });

describe("armarListaHorarios", () => {
  it("una línea por día, con la fecha larga una sola vez", () => {
    const lista = armarListaHorarios([
      h("2026-12-10", "mañana jueves 10 de diciembre", "9:00 a.m."),
      h("2026-12-10", "mañana jueves 10 de diciembre", "10:30 a.m."),
      h("2026-12-10", "mañana jueves 10 de diciembre", "4:00 p.m."),
      h("2026-12-11", "viernes 11 de diciembre", "9:00 a.m."),
    ]);
    expect(lista).toBe(
      "• mañana jueves 10 de diciembre: 9:00 a.m., 10:30 a.m. y 4:00 p.m.\n• viernes 11 de diciembre: 9:00 a.m."
    );
    expect(lista.match(/jueves/g)).toHaveLength(1);
  });

  it("unirConY", () => {
    expect(unirConY([])).toBe("");
    expect(unirConY(["a"])).toBe("a");
    expect(unirConY(["a", "b"])).toBe("a y b");
    expect(unirConY(["a", "b", "c"])).toBe("a, b y c");
  });
});

describe("limpiarIntroOferta", () => {
  const D = "Tengo estos horarios disponibles:";

  it("vacía → la frase por defecto", () => {
    expect(limpiarIntroOferta(undefined, D)).toBe(D);
    expect(limpiarIntroOferta("   ", D)).toBe(D);
  });

  it("una frase sin horarios se conserva", () => {
    expect(limpiarIntroOferta("¡Claro! Para tu corte tengo:", D)).toBe("¡Claro! Para tu corte tengo:");
  });

  it("quita las viñetas con hora que el modelo escribió y deja la frase", () => {
    const intro = "Estos son los horarios:\n• mañana a las 10:00 a.m.\n• mañana a las 11:30 a.m.";
    expect(limpiarIntroOferta(intro, D)).toBe("Estos son los horarios:");
  });

  it("si solo había viñetas, usa la frase por defecto", () => {
    expect(limpiarIntroOferta("- 10:00 a.m.\n- 11:00 a.m.", D)).toBe(D);
  });

  it("horas corridas en el texto (2 o más) → frase por defecto; una sola se tolera", () => {
    expect(limpiarIntroOferta("Tengo 10:00 a.m., 11:30 a.m. y 4 p.m. libres", D)).toBe(D);
    expect(limpiarIntroOferta("Hoy cerramos a las 6:00 p.m., pero mira:", D)).toBe("Hoy cerramos a las 6:00 p.m., pero mira:");
  });

  it("una viñeta sin hora (otra cosa) se conserva", () => {
    expect(limpiarIntroOferta("Antes de agendar:\n• Llega 5 min antes", D)).toBe("Antes de agendar:\n• Llega 5 min antes");
  });
});

describe("redactarOferta", () => {
  it("apertura + lista, sin duplicar", () => {
    const texto = redactarOferta({
      intro: "Te propongo:\n• hoy 10:00 a.m.",
      slots: [h("2026-12-10", "hoy jueves 10 de diciembre", "10:00 a.m."), h("2026-12-10", "hoy jueves 10 de diciembre", "11:00 a.m.")],
    });
    expect(texto).toBe("Te propongo:\n• hoy jueves 10 de diciembre: 10:00 a.m. y 11:00 a.m.");
  });
});
