import { describe, expect, it } from "vitest";
import { anyoneAvailable, initialsOf, staffStatusFor } from "@/lib/booking-staff";
import { publicBookSchema } from "@/lib/event-types";

const slots = [
  { startUtc: "2026-06-10T15:00:00.000Z", staffIds: ["ana", "luis"] },
  { startUtc: "2026-06-10T17:00:00.000Z", staffIds: ["luis"] },
  { startUtc: "2026-06-10T19:00:00.000Z", staffIds: ["luis"] },
];

describe("estado de cada profesional en la reserva pública", () => {
  it("sin hora elegida: disponible si tiene algún hueco ese día; si no, «sin servicio»", () => {
    expect(staffStatusFor({ staffId: "ana", slots })).toEqual({ status: "available", firstUtc: "2026-06-10T15:00:00.000Z" });
    expect(staffStatusFor({ staffId: "marta", slots })).toEqual({ status: "none", firstUtc: null });
  });

  it("con hora elegida: disponible a esa hora, o «disponible más tarde» con su primera hora libre", () => {
    expect(staffStatusFor({ staffId: "ana", slots, chosenStartUtc: "2026-06-10T15:00:00.000Z" }).status).toBe("available");
    const later = staffStatusFor({ staffId: "luis", slots, chosenStartUtc: "2026-06-10T16:00:00.000Z" });
    expect(later).toEqual({ status: "later", firstUtc: "2026-06-10T15:00:00.000Z" });
    expect(staffStatusFor({ staffId: "marta", slots, chosenStartUtc: "2026-06-10T15:00:00.000Z" }).status).toBe("none");
  });

  it("«Cualquiera» está disponible si hay algún hueco (o el de la hora elegida)", () => {
    expect(anyoneAvailable(slots)).toBe(true);
    expect(anyoneAvailable([])).toBe(false);
    expect(anyoneAvailable(slots, "2026-06-10T17:00:00.000Z")).toBe(true);
    expect(anyoneAvailable(slots, "2026-06-10T18:00:00.000Z")).toBe(false);
  });

  it("las iniciales salen del nombre", () => {
    expect(initialsOf("Ana Pérez")).toBe("AP");
    expect(initialsOf("Luis")).toBe("LU");
    expect(initialsOf("  ")).toBe("?");
  });
});

describe("reserva pública sin sesión: el cuerpo", () => {
  const base = { startUtc: "2026-06-10T15:00:00.000Z", visitor: { name: "Cliente Prueba", phone: "987654321", email: "", notes: "", website: "" } };

  it("acepta la reserva sin profesional (Cualquiera) y con uno elegido", () => {
    expect(publicBookSchema.safeParse(base).success).toBe(true);
    expect(publicBookSchema.safeParse({ ...base, staffId: null }).success).toBe(true);
    expect(publicBookSchema.safeParse({ ...base, staffId: "stf_abc" }).success).toBe(true);
  });

  it("rechaza un profesional vacío y campos que no existen (esquema estricto)", () => {
    expect(publicBookSchema.safeParse({ ...base, staffId: "" }).success).toBe(false);
    expect(publicBookSchema.safeParse({ ...base, organizationId: "org_x" }).success).toBe(false);
  });
});
