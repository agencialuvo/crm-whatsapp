"use client";

import { useState } from "react";
import { Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PAYMENT_STATUS_LABEL, type TeamPayment } from "@/lib/booking-payment";
import { dayLabelInTz, format12h } from "@/lib/time/slots";

/**
 * Paso 4 — El cobro de una reserva por enlace, en el panel de la cita: cuánto, de qué tipo, en qué estado y con qué
 * referencia. Si sigue pendiente, el equipo confirma el pago (con la referencia del comprobante) o libera el hueco.
 */
export function BookingPaymentPanel({
  payment,
  timezone,
  busy,
  onConfirm,
  onFail,
}: {
  payment: TeamPayment;
  timezone: string;
  busy: boolean;
  onConfirm: (reference: string) => void;
  onFail: () => void;
}) {
  const [reference, setReference] = useState("");
  const [releasing, setReleasing] = useState(false);
  const pending = payment.status === "pending";
  const tone =
    payment.status === "paid" ? "success" : pending ? "warning" : "secondary";
  return (
    <section className="space-y-3 border-b p-4" aria-label="Pago de la reserva">
      <div className="flex items-center justify-between gap-2">
        <p className="kicker flex items-center gap-1.5">
          <Wallet className="h-3.5 w-3.5" aria-hidden /> Pago
        </p>
        <Badge variant={tone}>{PAYMENT_STATUS_LABEL[payment.status]}</Badge>
      </div>
      <p className="text-sm">
        <span className="font-semibold">{payment.amountLabel}</span> · {payment.modeLabel}
      </p>
      {payment.status === "paid" && (
        <p className="text-xs text-text-3">
          {payment.paidAt && `Confirmado el ${dayLabelInTz(payment.paidAt, timezone)}, ${format12h(payment.paidAt, timezone)}`}
          {payment.confirmedBy === "team" ? " por el equipo" : ""}
          {payment.reference ? ` · Ref.: ${payment.reference}` : ""}
        </p>
      )}
      {pending && (
        <div className="space-y-2 rounded-sm bg-warning-tint p-3 text-sm text-warning-text">
          <p>
            El horario está retenido
            {payment.holdExpiresAt
              ? ` hasta las ${format12h(payment.holdExpiresAt, timezone)}`
              : ""}
            . Cuando recibas el pago, confírmalo para agendar la cita.
          </p>
          {releasing ? (
            <div className="space-y-2">
              <p className="font-medium">¿El pago no llegó? El horario queda libre y la reserva se cancela.</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => setReleasing(false)}>
                  Volver
                </Button>
                <Button size="sm" variant="destructive" disabled={busy} onClick={onFail}>
                  Sí, liberar el horario
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <Input
                value={reference}
                maxLength={120}
                placeholder="Referencia o n.º de operación (opcional)"
                aria-label="Referencia del pago"
                onChange={(e) => setReference(e.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={busy} onClick={() => onConfirm(reference.trim())}>
                  Confirmar pago
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} className="text-danger-text" onClick={() => setReleasing(true)}>
                  El pago no llegó
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      {!pending && payment.status !== "paid" && (
        <p className="text-xs text-text-3">La reserva ya no espera este pago y el horario quedó libre.</p>
      )}
    </section>
  );
}
