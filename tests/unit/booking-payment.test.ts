import { describe, expect, it } from "vitest";
import {
  chargeFor,
  holdExpiry,
  holdIsLive,
  holdRemainingLabel,
  moneyLabel,
  paymentActionSchema,
} from "@/lib/booking-payment";
import { selfServiceDecision } from "@/lib/booking-manage";
import { eventTypeCreateSchema, eventTypePatchSchema } from "@/lib/event-types";
import { eventProblem } from "@/server/agenda/event-types";

const NOW = new Date("2026-10-18T13:00:00Z");
const RULES = { allowCancel: true, allowReschedule: true, cutoffMinutes: 1440 };

describe("Paso 4 — cobro de una reserva por enlace (reglas puras)", () => {
  it("chargeFor: gratis no cobra; anticipo y pago completo cobran el monto del evento", () => {
    expect(chargeFor({ pricingMode: "free", priceCents: 0, currency: "PEN" })).toBeNull();
    expect(chargeFor({ pricingMode: "deposit", priceCents: 2500, currency: "PEN" })).toEqual({ mode: "deposit", amountCents: 2500, currency: "PEN" });
    expect(chargeFor({ pricingMode: "full_payment", priceCents: 12000, currency: "USD" })).toEqual({ mode: "full_payment", amountCents: 12000, currency: "USD" });
    // Un monto en cero nunca cobra (no queda una reserva esperando un pago de 0).
    expect(chargeFor({ pricingMode: "deposit", priceCents: 0, currency: "PEN" })).toBeNull();
  });

  it("la retención vence exactamente al cumplirse el plazo", () => {
    const until = holdExpiry(NOW, 15);
    expect(until.toISOString()).toBe("2026-10-18T13:15:00.000Z");
    expect(holdIsLive("pendiente_pago", until, new Date(until.getTime() - 1))).toBe(true);
    expect(holdIsLive("pendiente_pago", until, until)).toBe(false);
    expect(holdIsLive("pendiente_pago", null, NOW)).toBe(false);
    // Solo una reserva pendiente retiene: una agendada o cancelada no.
    expect(holdIsLive("agendada", until, NOW)).toBe(false);
    expect(holdIsLive("cancelada", until, NOW)).toBe(false);
  });

  it("textos del contador y del monto", () => {
    expect(holdRemainingLabel(new Date(NOW.getTime() + 12 * 60_000), NOW)).toBe("12 min");
    expect(holdRemainingLabel(new Date(NOW.getTime() + 45_000), NOW)).toBe("45 s");
    expect(holdRemainingLabel(new Date(NOW.getTime() - 1), NOW)).toBe("0 s");
    expect(moneyLabel(2500, "PEN")).toBe("S/ 25.00");
    expect(moneyLabel(1050, "USD")).toBe("US$ 10.50");
  });

  it("el equipo solo puede confirmar (con referencia opcional) o marcar fallido; nada más", () => {
    expect(paymentActionSchema.parse({ action: "confirm", reference: "  OP-123 " })).toEqual({ action: "confirm", reference: "OP-123" });
    expect(paymentActionSchema.parse({ action: "confirm" })).toEqual({ action: "confirm", reference: null });
    expect(paymentActionSchema.parse({ action: "fail" })).toEqual({ action: "fail" });
    expect(paymentActionSchema.safeParse({ action: "refund" }).success).toBe(false);
    expect(paymentActionSchema.safeParse({ action: "fail", reference: "x" }).success).toBe(false);
    expect(paymentActionSchema.safeParse({ action: "confirm", reference: "x".repeat(121) }).success).toBe(false);
  });

  it("autogestión: quien aún no pagó puede soltar su reserva, pero no moverla", () => {
    const start = new Date(NOW.getTime() + 3 * 3_600_000); // dentro del plazo de «1 día» (ya es tarde para cambiar una cita confirmada)
    const pending = selfServiceDecision({ status: "pendiente_pago", scheduledAt: start, now: NOW, rules: RULES });
    expect(pending.cancel).toEqual({ ok: true });
    expect(pending.reschedule).toMatchObject({ ok: false, reason: "unpaid" });
    // El mismo caso con la cita ya confirmada sí lo frena el plazo.
    const confirmed = selfServiceDecision({ status: "agendada", scheduledAt: start, now: NOW, rules: RULES });
    expect(confirmed.cancel).toMatchObject({ ok: false, reason: "too_late" });
    // Aunque el evento no deje cancelar, soltar una reserva sin pagar siempre se puede.
    const locked = selfServiceDecision({ status: "pendiente_pago", scheduledAt: start, now: NOW, rules: { ...RULES, allowCancel: false } });
    expect(locked.cancel).toEqual({ ok: true });
    // Una reserva pendiente cuya hora ya pasó no se puede soltar (ya empezó).
    const past = selfServiceDecision({ status: "pendiente_pago", scheduledAt: new Date(NOW.getTime() - 60_000), now: NOW, rules: RULES });
    expect(past.cancel).toMatchObject({ ok: false });
  });

  it("el evento valida «cómo pagar» y el tiempo para pagar", () => {
    const ok = eventTypeCreateSchema.parse({ name: "Consulta", pricingMode: "deposit", priceCents: 2500, paymentInstructions: "  Yape 999  " });
    expect(ok.paymentInstructions).toBe("Yape 999");
    expect(ok.paymentHoldMinutes).toBe(15);
    expect(eventTypeCreateSchema.safeParse({ name: "Consulta", paymentHoldMinutes: 4 }).success).toBe(false);
    expect(eventTypeCreateSchema.safeParse({ name: "Consulta", paymentHoldMinutes: 121 }).success).toBe(false);
    expect(eventTypeCreateSchema.safeParse({ name: "Consulta", paymentInstructions: "x".repeat(601) }).success).toBe(false);
    expect(eventTypePatchSchema.parse({ paymentHoldMinutes: 30 })).toEqual({ paymentHoldMinutes: 30 });
    expect(eventTypePatchSchema.parse({ paymentInstructions: "" })).toEqual({ paymentInstructions: null });
  });

  it("un evento que cobra sin decir cómo pagar queda como «con problema» (no se reserva)", () => {
    const base = { assignmentMode: "auto" as const, staffId: null, modality: "in_person" as const, locationText: null };
    expect(eventProblem({ ...base, pricingMode: "free", paymentInstructions: null })).toBeNull();
    expect(eventProblem({ ...base, pricingMode: "deposit", paymentInstructions: "Yape 999" })).toBeNull();
    expect(eventProblem({ ...base, pricingMode: "deposit", paymentInstructions: null })).toMatch(/cómo debe pagar/);
    expect(eventProblem({ ...base, pricingMode: "full_payment", paymentInstructions: "   " })).toMatch(/cómo debe pagar/);
  });
});
