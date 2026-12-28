import { describe, expect, it } from "vitest";
import { reaccionAMeta, REACCION_META, resultadoDeEnvio, senalesVacias, textoPausaMeta, motivoOmisionTexto } from "@/lib/segments/campana";
import { classifyError } from "@/server/automation/engine";

/** Segmentos (Paso 4): cómo reacciona una campaña a 131049, 131048 y 130429, y cómo se lee el error de Meta en la cola. */
describe("reaccionAMeta", () => {
  const s = (p: Partial<ReturnType<typeof senalesVacias>>) => ({ ...senalesVacias(), ...p });

  it("sin señales sigue", () => {
    expect(reaccionAMeta(senalesVacias(), 300)).toEqual({ accion: "seguir" });
  });
  it("131048 (spam del número): con uno basta para pausar", () => {
    expect(reaccionAMeta(s({ c131048: 1 }), 300)).toEqual({ accion: "pausar", codigo: 131048 });
  });
  it("131049 (marketing limitado a una persona): uno o dos siguen; tres pausan", () => {
    expect(reaccionAMeta(s({ c131049: 2 }), 300)).toEqual({ accion: "seguir" });
    expect(reaccionAMeta(s({ c131049: REACCION_META.pausaLimiteMarketing }), 300)).toEqual({ accion: "pausar", codigo: 131049 });
  });
  it("130429 (ráfaga): una reciente frena; repetida pese a frenar, pausa", () => {
    expect(reaccionAMeta(s({ c130429: 1, rafagaReciente: 1 }), 300)).toEqual({ accion: "frenar", codigo: 130429, minutos: 10 });
    expect(reaccionAMeta(s({ c130429: 5, rafagaReciente: 1 }), 300)).toEqual({ accion: "pausar", codigo: 130429 });
    // Una de hace rato (fuera de los 10 min) ya no frena.
    expect(reaccionAMeta(s({ c130429: 1, rafagaReciente: 0 }), 300)).toEqual({ accion: "seguir" });
  });
  it("frenar nunca es más rápido que el ritmo elegido", () => {
    expect(reaccionAMeta(s({ c130429: 1, rafagaReciente: 1 }), 3600)).toMatchObject({ minutos: 60 });
  });
  it("lo más grave gana", () => {
    expect(reaccionAMeta(s({ c131048: 1, c130429: 9, c131049: 9, rafagaReciente: 3 }), 300)).toMatchObject({ codigo: 131048 });
    expect(reaccionAMeta(s({ c131049: 3, rafagaReciente: 1 }), 300)).toMatchObject({ accion: "pausar", codigo: 131049 });
  });
  it("el aviso dice qué pasó, el código y cuánto esperar", () => {
    for (const c of [131048, 131049, 130429] as const) {
      const t = textoPausaMeta("Reactivar", c);
      expect(t).toContain("«Reactivar»");
      expect(t).toContain(String(c));
      expect(t).toContain("60 min");
    }
  });
});

describe("resultadoDeEnvio con errores de Meta", () => {
  it("131049 es de la persona, no un fallo: queda omitido con su motivo", () => {
    const r = resultadoDeEnvio({ status: "failed", error: "meta_error: limitado (Meta 131049)" });
    expect(r).toMatchObject({ estado: "omitido", motivo: "meta_marketing_limit" });
    expect(motivoOmisionTexto("meta_marketing_limit")).toContain("131049");
  });
  it("otros rechazos siguen siendo fallo", () => {
    expect(resultadoDeEnvio({ status: "failed", error: "meta_error: x (Meta 131048)" })).toMatchObject({ estado: "fallido", motivo: "send_failed" });
    expect(resultadoDeEnvio({ status: "failed", error: "meta_error: x (Meta 130429)" })).toMatchObject({ estado: "fallido" });
  });
});

describe("classifyError con el código de Meta", () => {
  const sendError = (code: string, metaCode: number | null, message = "Meta dijo no") =>
    Object.assign(new Error(message), { name: "SendError", code, ...(metaCode !== null ? { metaError: { code: metaCode, details: null } } : {}) });

  it("el código de Meta viaja en el texto (una sola vez)", () => {
    expect(classifyError(sendError("meta_error", 131049)).message).toBe("Meta dijo no (Meta 131049)");
    expect(classifyError(sendError("meta_error", 131049, "ya dice (Meta 131049)")).message).toBe("ya dice (Meta 131049)");
    expect(classifyError(sendError("meta_error", null)).message).toBe("Meta dijo no");
  });
  it("130429 se reintenta con espera; 131048 y 131049 no", () => {
    expect(classifyError(sendError("meta_error", 130429)).recoverable).toBe(true);
    expect(classifyError(sendError("meta_error", 131048)).recoverable).toBe(false);
    expect(classifyError(sendError("meta_error", 131049)).recoverable).toBe(false);
    expect(classifyError(sendError("meta_error", 100)).recoverable).toBe(false);
    expect(classifyError(sendError("meta_unavailable", null)).recoverable).toBe(true);
  });
});
