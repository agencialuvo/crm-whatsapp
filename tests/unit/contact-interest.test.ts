import { describe, expect, it } from "vitest";
import { registrarInteresSchema } from "@/lib/segments/interes";

describe("registrarInteresSchema (contrato del interés estructurado)", () => {
  const base = { contactId: "ct_1", source: "manual" as const };

  it("acepta un servicio o una oferta, no los dos ni ninguno", () => {
    expect(registrarInteresSchema.safeParse({ ...base, serviceId: "srv_1" }).success).toBe(true);
    expect(registrarInteresSchema.safeParse({ ...base, comboId: "cmb_1" }).success).toBe(true);
    expect(registrarInteresSchema.safeParse({ ...base, serviceId: "srv_1", comboId: "cmb_1" }).success).toBe(false);
    expect(registrarInteresSchema.safeParse(base).success).toBe(false);
    expect(registrarInteresSchema.safeParse({ ...base, serviceId: "", comboId: null }).success).toBe(false);
  });

  it("rechaza fuentes desconocidas y campos de más (organizationId no se acepta del cliente)", () => {
    expect(registrarInteresSchema.safeParse({ ...base, serviceId: "srv_1", source: "web" }).success).toBe(false);
    expect(registrarInteresSchema.safeParse({ ...base, serviceId: "srv_1", organizationId: "org_x" }).success).toBe(false);
  });

  it("acota la referencia de la fuente", () => {
    expect(registrarInteresSchema.safeParse({ ...base, serviceId: "srv_1", sourceRef: "x".repeat(201) }).success).toBe(false);
    expect(registrarInteresSchema.safeParse({ ...base, serviceId: "srv_1", sourceRef: "ad_123" }).success).toBe(true);
  });
});
