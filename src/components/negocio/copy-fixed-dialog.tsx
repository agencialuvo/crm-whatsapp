"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch, describeError } from "@/components/negocio/api";
import { MoneyInput } from "@/components/negocio/fields";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { parseMoneyToCents } from "@/lib/money";
import type { CarryOverItemDto, CarryOverPreviewDto } from "@/lib/salon/expenses";
import { centsToInput, MONTH_NAMES } from "@/lib/salon/format";

/** «Octubre 2026» a partir de AAAA-MM. */
function monthLabel(month: string): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month} ${month.slice(0, 4)}`;
}

/** dd/mm/aaaa a partir de AAAA-MM-DD. */
function dayLabel(day: string): string {
  return `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
}

type Row = { item: CarryOverItemDto; checked: boolean; amount: string };

/**
 * Módulo SALON — «Copiar fijos del mes anterior»: lista los gastos fijos del mes pasado con casilla y monto
 * editable y crea sus copias en el mes en curso (mismo día del mes). No toca los originales ni ningún mes
 * anterior. Si ya hay un gasto con el mismo nombre este mes, lo marca y pide confirmar antes de copiarlo.
 */
export function CopyFixedDialog({
  currency,
  onClose,
  onCopied,
}: {
  currency: string;
  onClose: () => void;
  onCopied: (count: number) => void;
}) {
  const [preview, setPreview] = useState<CarryOverPreviewDto | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDuplicates, setConfirmDuplicates] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    apiFetch<CarryOverPreviewDto>("/api/negocio/gastos/copiar-fijos")
      .then((r) => {
        if (!alive) return;
        setPreview(r);
        // Lo repetido nace sin marcar: copiarlo es una decisión explícita.
        setRows(r.items.map((item) => ({ item, checked: !item.duplicate && !item.autoCreated, amount: centsToInput(item.totalPriceCents) })));
      })
      .catch((err) => alive && setLoadError(describeError(err)));
    return () => {
      alive = false;
    };
  }, []);

  // Lo que viene de una repetición vigente se crea solo: no se puede elegir para copiar.
  const copyable = useMemo(() => rows.filter((r) => !r.item.autoCreated), [rows]);
  const selected = useMemo(() => rows.filter((r) => r.checked && !r.item.autoCreated), [rows]);
  const repeatedSelected = selected.filter((r) => r.item.duplicate);
  const needsConfirm = repeatedSelected.length > 0;

  function patch(id: string, change: Partial<Row>) {
    setRows((list) => list.map((r) => (r.item.sourceId === id ? { ...r, ...change } : r)));
    setFormError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const items: { sourceId: string; totalPriceCents: number }[] = [];
    for (const r of selected) {
      const cents = parseMoneyToCents(r.amount);
      if (cents === null || Number.isNaN(cents) || cents < 0) {
        setFormError(`Revisa el monto de «${r.item.name}».`);
        return;
      }
      items.push({ sourceId: r.item.sourceId, totalPriceCents: cents });
    }
    if (items.length === 0) {
      setFormError("Elige al menos un gasto.");
      return;
    }
    if (needsConfirm && !confirmDuplicates) {
      setFormError("Confirma que quieres copiar los gastos que ya existen este mes.");
      return;
    }
    setBusy(true);
    try {
      const r = await apiFetch<{ created: number }>("/api/negocio/gastos/copiar-fijos", {
        method: "POST",
        json: { items, confirmDuplicates: needsConfirm && confirmDuplicates },
      });
      onCopied(r.created);
    } catch (err) {
      setFormError(describeError(err));
      setBusy(false);
    }
  }

  const loading = preview === null && !loadError;

  return (
    <Modal
      title="Copiar fijos del mes anterior"
      description={
        preview
          ? `Crea en ${monthLabel(preview.targetMonth)} una copia de tus gastos fijos de ${monthLabel(preview.sourceMonth)}. Los originales no cambian.`
          : "Crea este mes una copia de tus gastos fijos del mes pasado."
      }
      size="lg"
      onClose={onClose}
      busy={busy}
    >
      <form onSubmit={submit} noValidate>
        {loading && <p className="text-sm text-text-2">Cargando…</p>}
        {loadError && (
          <p role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
            {loadError}
          </p>
        )}
        {preview && rows.length === 0 && (
          <p className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-text-2">
            No hay gastos fijos en {monthLabel(preview.sourceMonth)} para copiar.
          </p>
        )}

        {rows.length > 0 && (
          <>
            <div className="mb-2 flex items-center justify-between text-xs text-text-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-primary"
                  checked={copyable.length > 0 && selected.length === copyable.length}
                  onChange={(e) => setRows((list) => list.map((r) => (r.item.autoCreated ? r : { ...r, checked: e.target.checked })))}
                  disabled={busy}
                />
                Elegir todos
              </label>
              <span>
                {selected.length} de {copyable.length} elegidos
              </span>
            </div>
            <ul className="divide-y rounded-md border">
              {rows.map((r) => (
                <li key={r.item.sourceId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <label className="flex min-w-0 flex-1 items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4 shrink-0 accent-primary"
                      checked={r.checked && !r.item.autoCreated}
                      onChange={(e) => patch(r.item.sourceId, { checked: e.target.checked })}
                      disabled={busy || r.item.autoCreated}
                      aria-label={`Copiar ${r.item.name}`}
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{r.item.name}</span>
                      <span className="block text-xs text-text-3">
                        {dayLabel(r.item.sourceDate)} → {dayLabel(r.item.newDate)}
                      </span>
                      {r.item.autoCreated && (
                        <span className="mt-0.5 inline-block rounded-full border border-brand-soft bg-brand-tint px-2 py-0.5 text-[11px] font-semibold text-brand-text">
                          Se crea sola (es una repetición)
                        </span>
                      )}
                      {r.item.duplicate && !r.item.autoCreated && (
                        <span className="mt-0.5 inline-block rounded-full border border-warning-soft bg-warning-tint px-2 py-0.5 text-[11px] font-semibold text-warning-text">
                          Ya hay un gasto con este nombre este mes
                        </span>
                      )}
                    </span>
                  </label>
                  <div className="w-36 shrink-0">
                    <MoneyInput
                      id={`copy-${r.item.sourceId}`}
                      value={r.amount}
                      onChange={(v) => patch(r.item.sourceId, { amount: v })}
                      currency={currency}
                      disabled={busy || !r.checked || r.item.autoCreated}
                    />
                  </div>
                </li>
              ))}
            </ul>

            {needsConfirm && (
              <label className="mt-3 flex items-start gap-2 rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                  checked={confirmDuplicates}
                  onChange={(e) => setConfirmDuplicates(e.target.checked)}
                  disabled={busy}
                />
                <span>
                  Ya hay este mes un gasto con el mismo nombre que {repeatedSelected.length === 1 ? "1 de los elegidos" : `${repeatedSelected.length} de los elegidos`}
                  {" "}({repeatedSelected.map((r) => r.item.name).join(", ")}). Confirmo que quiero copiarlos de todos modos y que
                  queden duplicados.
                </span>
              </label>
            )}
          </>
        )}

        <ModalFooter error={formError}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || selected.length === 0}>
            {busy ? "Copiando…" : selected.length === 1 ? "Copiar 1 gasto" : `Copiar ${selected.length} gastos`}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
