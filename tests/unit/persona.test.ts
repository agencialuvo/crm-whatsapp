import { describe, expect, it } from "vitest";
import { esRespuestaDePersona } from "@/lib/agent/persona";
import { atendidoPorPersona, debidosVigentes } from "@/server/ai/orden-turno";

const t = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n));

describe("A3 — esRespuestaDePersona", () => {
  it.each([
    ["operator", true],
    ["manual", true],
    ["template", true],
    [undefined, true],
    ["ai", false],
    ["automation", false],
  ])("saliente %s (aiGenerated=%s)", (origin, esperado) => {
    const aiGenerated = origin === "ai";
    expect(esRespuestaDePersona({ direction: "out", aiGenerated, origin })).toBe(esperado);
  });

  it("un entrante nunca es una persona", () => {
    expect(esRespuestaDePersona({ direction: "in", aiGenerated: false, origin: "operator" })).toBe(false);
  });
});

describe("A3 — orden-turno ignora las automatizaciones", () => {
  const entrante = { id: "m1", direction: "in" as const, aiGenerated: false, origin: "operator", createdAt: t(1) };
  const auto = { id: "m2", direction: "out" as const, aiGenerated: false, origin: "automation", createdAt: t(2) };
  const persona = { ...auto, id: "m3", origin: "operator" };

  it("un saludo automático después del entrante no lo da por atendido", () => {
    expect(atendidoPorPersona([entrante, auto])).toBe(false);
    expect(debidosVigentes([entrante, auto], [entrante])).toEqual([entrante]);
  });

  it("una persona sí lo atiende", () => {
    expect(atendidoPorPersona([entrante, persona])).toBe(true);
    expect(debidosVigentes([entrante, persona], [entrante])).toEqual([]);
  });
});

describe("A3 — el despacho al cerebro externo tampoco cuenta una automatización como persona", () => {
  it("rafagaDe excluye origin = 'automation' al decidir qué saldó una respuesta (misma regla que turn-guard)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/server/brains/deliver.ts", "utf8");
    const bloque = src.slice(src.indexOf("select max(s.created_at)"), src.indexOf("'-infinity'::timestamp"));
    expect(bloque).toContain("s.ai_generated = false");
    expect(bloque).toContain("s.origin <> 'automation'");
  });
});
