import { describe, expect, it } from "vitest";
import { CONSENT_LABELS, CONSENT_SOURCES, consentSourceSchema, consentSummary } from "@/lib/contact-consent";

describe("permiso de WhatsApp: reglas puras", () => {
  it("solo acepta los cuatro orígenes y todos tienen su texto de negocio", () => {
    for (const s of CONSENT_SOURCES) {
      expect(consentSourceSchema.safeParse(s).success).toBe(true);
      expect(CONSENT_LABELS[s].length).toBeGreaterThan(0);
    }
    expect(consentSourceSchema.safeParse("porque_si").success).toBe(false);
    expect(consentSourceSchema.safeParse("").success).toBe(false);
  });
  it("el resumen dice cómo y cuándo, o nada si no hay permiso", () => {
    expect(consentSummary(null, null)).toBeNull();
    expect(consentSummary(undefined, "presencial")).toBeNull();
    const t = consentSummary("2026-01-03T15:00:00Z", "presencial");
    expect(t).toContain("En persona");
    expect(t).toContain("2026");
    expect(consentSummary("2026-01-03T15:00:00Z", null)).toMatch(/^El /); // origen desconocido: no inventa uno
  });
});
