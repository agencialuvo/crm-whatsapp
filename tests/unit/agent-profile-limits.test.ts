import { describe, expect, it } from "vitest";
import { AGENT_PROFILE_LIMITS, friendlyProfileError, profileOverflows } from "@/lib/agent/profile-limits";

describe("Agente — largo de lo que se pega en «Comportamiento»", () => {
  it("lo que cabe no se marca; lo que se pasa dice cuál campo y por cuánto", () => {
    expect(profileOverflows({ name: "Lía", instructions: "a".repeat(AGENT_PROFILE_LIMITS.instructions) })).toEqual([]);
    expect(profileOverflows({ tone: "x".repeat(600), greeting: "ok" })).toEqual([{ field: "tone", length: 600, max: 500 }]);
  });

  it("el nombre se cuenta sin los espacios de los bordes (el servidor hace trim)", () => {
    expect(profileOverflows({ name: `  ${"n".repeat(AGENT_PROFILE_LIMITS.name)}  ` })).toEqual([]);
    expect(profileOverflows({ name: "n".repeat(AGENT_PROFILE_LIMITS.name + 1) })).toHaveLength(1);
  });

  it("el rechazo técnico del servidor se traduce a algo que se entiende", () => {
    expect(friendlyProfileError("instructions: String must contain at most 8000 character(s)")).toContain("«Instrucciones» admite hasta");
    expect(friendlyProfileError("answer: String must contain at most 4000 character(s)")).toContain("«Respuesta»");
    expect(friendlyProfileError("No tienes permiso")).toBe("No tienes permiso");
  });
});
