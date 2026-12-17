"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Modal, ModalFooter } from "@/components/negocio/modal";

/** Qué cita se quiere cancelar desde la papelera, con lo necesario para que quien confirma sepa cuál es. */
export type CancelProposal = {
  bookingId: string;
  /** «Cancelar la cita de María». */
  title: string;
  /** «10:45 · Corte · con Ana». */
  detail: string;
};

/**
 * La papelera de la cita: pide confirmar y, al aceptar, la cancela en el servidor (la cancelación es lógica: la cita
 * queda `cancelada` con su historial y el horario queda libre). El servidor rechaza una cita ya realizada o cobrada y
 * su motivo se muestra aquí; la cita sigue donde estaba.
 */
export function CancelConfirm({
  cancel,
  onClose,
  onCancelled,
}: {
  cancel: CancelProposal;
  onClose: () => void;
  onCancelled: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/bookings/${cancel.bookingId}`, { method: "PATCH", json: { action: "cancel" } });
      onCancelled();
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={cancel.title} description={cancel.detail} onClose={onClose} busy={busy} size="sm">
      <p className="text-sm text-text-2">Su horario queda libre. La cita no se borra: queda registrada como cancelada.</p>
      <ModalFooter error={error}>
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          {error ? "Cerrar" : "Volver"}
        </Button>
        <Button type="button" variant="destructive" onClick={() => void confirm()} disabled={busy}>
          {busy ? "Cancelando…" : "Sí, cancelar la cita"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
