"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { NO_REPEAT, RepeatFields, repeatPayload, type RepeatState } from "@/components/negocio/repeat-fields";
import type { ExpenseItemDto } from "@/lib/salon/expenses";
import { money } from "@/lib/salon/format";

/**
 * «Hacer recurrente» sobre un gasto FIJO que ya existe: ese gasto es el primer mes y los siguientes se crean solos, con
 * la misma fecha y monto, hasta el mes elegido o hasta que se detenga.
 */
export function MakeRecurringDialog({
  item,
  currency,
  today,
  onClose,
  onDone,
}: {
  item: ExpenseItemDto;
  currency: string;
  today: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [repeat, setRepeat] = useState<RepeatState>({ ...NO_REPEAT, mode: "forever" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const payload = repeatPayload(repeat);
    if (!payload) {
      setError("Elige cómo se repite el gasto.");
      return;
    }
    if (payload.mode === "until" && !payload.untilMonth) {
      setError("Elige hasta qué mes se repite.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/negocio/gastos/${item.id}/recurrencia`, { method: "POST", json: { repeat: payload } });
      onDone();
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Hacer recurrente"
      description={`${item.name} · ${money(item.totalPriceCents, currency)} · ${item.expenseDate.slice(8, 10)}/${item.expenseDate.slice(5, 7)}. Los meses siguientes se crean solos; este gasto no cambia.`}
      onClose={onClose}
      busy={busy}
    >
      <form onSubmit={submit} noValidate>
        <RepeatFields
          value={repeat}
          onChange={(v) => {
            setRepeat(v);
            setError(null);
          }}
          startMonth={item.expenseDate.slice(0, 7)}
          currentMonth={today.slice(0, 7)}
          disabled={busy}
        />
        <ModalFooter error={error}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || repeat.mode === "none"}>
            {busy ? "Guardando…" : "Hacer recurrente"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
