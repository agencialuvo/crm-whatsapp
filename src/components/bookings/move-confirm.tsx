"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Modal, ModalFooter } from "@/components/negocio/modal";

/** A dónde se soltó una cita. `staffId` solo cuando cambia de profesional. */
export type MoveProposal = {
  bookingId: string;
  startUtc: string;
  staffId?: string;
  /** «Mover a las 11:15 con Ana». */
  title: string;
  detail: string;
};

/**
 * Nada se guarda hasta confirmar. La cita no se ha movido en pantalla, así que un rechazo del servidor (o cerrar)
 * la deja donde estaba; el motivo se muestra aquí.
 */
export function MoveConfirm({
  move,
  onClose,
  onMoved,
}: {
  move: MoveProposal;
  onClose: () => void;
  onMoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/bookings/${move.bookingId}`, {
        method: "PATCH",
        json: { action: "reschedule", startUtc: move.startUtc, ...(move.staffId && { staffId: move.staffId }) },
      });
      onMoved();
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={move.title} description={move.detail} onClose={onClose} busy={busy} size="sm">
      <ModalFooter error={error}>
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          {error ? "Dejar como estaba" : "Cancelar"}
        </Button>
        <Button type="button" onClick={() => void confirm()} disabled={busy}>
          {busy ? "Moviendo…" : "Mover"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
