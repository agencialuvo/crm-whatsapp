"use client";

import { useEffect, useState } from "react";
import { Clock, Wallet } from "lucide-react";
import type { PublicPayment } from "@/lib/booking-payment";

/** «12:05»: lo que falta, en minutos y segundos. */
function mmss(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Paso 4 — Lo que ve quien reservó un evento que cobra: cuánto pagar, cómo y el contador del horario que se le
 * guarda. Al llegar a cero avisa que el horario se liberó (el servidor lo cancela solo; esto es solo el espejo en pantalla).
 */
export function PaymentPending({
  payment,
  onExpired,
}: {
  payment: PublicPayment;
  /** Se llama una vez cuando el contador llega a cero (la página puede volver a consultar el estado real). */
  onExpired?: () => void;
}) {
  const deadline = payment.holdExpiresAt ? Date.parse(payment.holdExpiresAt) : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [deadline]);
  const left = deadline === null ? null : deadline - now;
  const expired = left !== null && left <= 0;
  useEffect(() => {
    if (expired) onExpired?.();
    // `onExpired` se llama una sola vez al vencer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expired]);

  if (expired) {
    return (
      <div role="alert" className="mt-4 rounded-lg border border-warning-soft bg-warning-tint p-3 text-sm text-warning-text">
        <p className="font-semibold">Se acabó el tiempo para pagar.</p>
        <p>Tu horario se liberó para otras personas. Puedes elegir uno nuevo cuando quieras.</p>
      </div>
    );
  }
  return (
    <div className="mt-4 space-y-2 rounded-lg border border-warning-soft bg-warning-tint p-3 text-sm text-warning-text">
      <p className="flex items-center gap-2 font-semibold">
        <Wallet className="h-4 w-4 shrink-0" aria-hidden />
        {payment.modeLabel}: {payment.amountLabel}
      </p>
      {payment.instructions ? (
        <p className="whitespace-pre-line text-text-1">{payment.instructions}</p>
      ) : (
        <p>El negocio se pondrá en contacto contigo para indicarte cómo pagar.</p>
      )}
      {left !== null && (
        <p className="flex items-center gap-2 text-xs" aria-live="off">
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
          Tu horario está guardado por <span className="font-semibold tabular-nums">{mmss(left)}</span>. Tu cita queda confirmada cuando el negocio confirme el pago.
        </p>
      )}
    </div>
  );
}
