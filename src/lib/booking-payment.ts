import { z } from "zod";

/**
 * Enlaces de reserva (Paso 4) — pagos y retención del hueco: reglas PURAS (sin base ni red) que comparten el servidor,
 * las páginas y las pruebas.
 *
 * Una reserva de un evento que cobra nace `pendiente_pago`: ocupa su hueco hasta `holdExpiresAt`. Si se confirma el
 * pago pasa a `agendada` (y recién ahí salen la confirmación y los recordatorios); si vence o falla, se cancela y el
 * hueco vuelve a estar libre.
 */

export const PAYMENT_MODES = ["deposit", "full_payment"] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const PAYMENT_STATUSES = ["pending", "paid", "failed", "expired", "cancelled"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_MODE_LABEL: Record<PaymentMode, string> = {
  deposit: "Anticipo",
  full_payment: "Pago completo",
};

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  pending: "Pendiente de pago",
  paid: "Pagado",
  failed: "Pago rechazado",
  expired: "Venció el plazo",
  cancelled: "Cancelado",
};

/** El instante hasta el que se le retiene el hueco a quien está pagando. */
export function holdExpiry(now: Date, holdMinutes: number): Date {
  return new Date(now.getTime() + Math.max(1, holdMinutes) * 60_000);
}

/** ¿La retención sigue en pie? (una reserva pendiente cuyo plazo ya pasó NO ocupa el hueco, aunque el barrido no haya corrido) */
export function holdIsLive(status: string, holdExpiresAt: Date | null, now: Date): boolean {
  if (status !== "pendiente_pago") return false;
  return holdExpiresAt != null && holdExpiresAt.getTime() > now.getTime();
}

/** «12 min», «45 s»: lo que le queda a la retención (para el contador de la pantalla). */
export function holdRemainingLabel(holdExpiresAt: Date | string, now: Date): string {
  const ms = new Date(holdExpiresAt).getTime() - now.getTime();
  if (ms <= 0) return "0 s";
  const s = Math.ceil(ms / 1000);
  if (s >= 60) return `${Math.ceil(s / 60)} min`;
  return `${s} s`;
}

/** Monto en texto («S/ 25.00», «US$ 10.00»). */
export function moneyLabel(cents: number, currency: string): string {
  const symbol = currency === "PEN" ? "S/" : currency === "USD" ? "US$" : currency;
  return `${symbol} ${(cents / 100).toFixed(2)}`;
}

/** Lo que el cliente ve de su pago (el enlace de gestión y la confirmación en pantalla). Sin ids internos. */
export type PublicPayment = {
  status: PaymentStatus;
  mode: PaymentMode;
  modeLabel: string;
  amountCents: number;
  currency: string;
  amountLabel: string;
  /** Cómo pagar (texto del negocio). */
  instructions: string | null;
  /** Hasta cuándo se le guarda el hueco (ISO); null si ya no aplica. */
  holdExpiresAt: string | null;
  reference: string | null;
};

/** Lo que ve el equipo en la cita. */
export type TeamPayment = PublicPayment & {
  id: string;
  paidAt: string | null;
  confirmedBy: "team" | "system" | null;
  createdAt: string;
};

/** Lo que el equipo puede hacer con un pago pendiente. */
export const paymentActionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("confirm"),
      reference: z
        .string()
        .trim()
        .max(120, "La referencia es muy larga")
        .optional()
        .transform((v) => (v ? v : null)),
    })
    .strict(),
  z.object({ action: z.literal("fail") }).strict(),
]);

export type PaymentAction = z.output<typeof paymentActionSchema>;

/** Qué se le cobra al reservar un evento: null = gratis (se confirma al instante, como siempre). */
export function chargeFor(event: { pricingMode: string; priceCents: number; currency: string }): {
  mode: PaymentMode;
  amountCents: number;
  currency: string;
} | null {
  if (event.pricingMode !== "deposit" && event.pricingMode !== "full_payment") return null;
  if (event.priceCents <= 0) return null;
  return { mode: event.pricingMode, amountCents: event.priceCents, currency: event.currency };
}
