"use client";

import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch, describeError } from "@/components/negocio/api";
import type { RegularizeResultDto, UnstampedSalesPreviewDto } from "@/lib/loyalty";
import { money } from "@/lib/salon/format";

/** `2026-03` → «marzo de 2026». */
function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return new Date(y, m - 1, 1).toLocaleDateString("es", { month: "long", year: "numeric" });
}

const dayLabel = (d: string) => d.split("-").reverse().join("/");

/**
 * Ajustes → Fidelización: diagnóstico de SOLO LECTURA de ventas anteriores que hoy cumplirían las reglas y no tienen
 * sello. No otorga sellos ni cambia el historial; solo cuenta. Se consulta a pedido (no al abrir la pantalla).
 */
export function LoyaltyPreviewCard({ currency }: { currency: string }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<UnstampedSalesPreviewDto | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<RegularizeResultDto | null>(null);

  async function run(keepDone = false) {
    setBusy(true);
    setError(null);
    setConfirming(false);
    if (!keepDone) setDone(null);
    try {
      const qs = new URLSearchParams();
      if (from) qs.set("from", from);
      if (to) qs.set("to", to);
      const q = qs.toString();
      setData(await apiFetch<UnstampedSalesPreviewDto>(`/api/loyalty/preview${q ? `?${q}` : ""}`));
    } catch (err) {
      setData(null);
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  /** Otorga los sellos de lo que la vista previa mostró (mismo rango y mismo conteo). */
  async function regularize() {
    if (!data) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiFetch<RegularizeResultDto>("/api/loyalty/regularize", {
        method: "POST",
        json: { confirm: true, expectedSales: data.totals.sales, from: data.range.from, to: data.range.to },
      });
      setDone(result);
      setConfirming(false);
      await run(true);
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Ventas anteriores sin sello</CardTitle>
        <CardDescription>
          Primero un diagnóstico de solo lectura: cuenta las ventas ya cobradas que, con las reglas de hoy, sí habrían ganado sello
          y no lo tienen (por ejemplo, las de antes de encender el programa o con otro mínimo). Contar no otorga
          sellos ni modifica el historial; otorgarlos es un paso aparte que debes confirmar. Quedan fuera las ventas sin cliente, con descuento de cumpleaños, con canje de premio y
          las de pruebas.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="loy-prev-from">Desde (opcional)</Label>
            <Input id="loy-prev-from" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} disabled={busy} className="w-40" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="loy-prev-to">Hasta (opcional)</Label>
            <Input id="loy-prev-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} disabled={busy} className="w-40" />
          </div>
          <Button type="button" variant="outline" onClick={() => void run()} disabled={busy}>
            {busy ? "Revisando…" : "Revisar ventas anteriores"}
          </Button>
        </div>
        <p className="text-xs text-text-3">Sin fechas se revisa todo el historial. Usa las reglas guardadas, no lo que estés editando.</p>

        {error && (
          <p role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
            {error}
          </p>
        )}

        {done && (
          <p role="status" className="rounded-md border border-success-soft bg-success-tint px-3 py-2 text-sm text-success-text">
            Listo: {done.stamped} sello{done.stamped === 1 ? "" : "s"} otorgado{done.stamped === 1 ? "" : "s"}
            {done.skipped > 0 ? `, ${done.skipped} omitida${done.skipped === 1 ? "" : "s"} (ya no aplicaban)` : ""}
            {done.failed > 0 ? `, ${done.failed} con error` : ""}.
            {done.hasMore ? " Quedan más ventas: revisa el conteo y repite la acción." : ""}
          </p>
        )}

        {data && !data.enabled && (
          <p role="status" className="text-sm text-text-2">
            El programa está apagado: con él apagado ninguna venta suma sello, así que no hay nada que contar.
          </p>
        )}

        {data && data.enabled && (
          <div role="status" className="space-y-3">
            {data.totals.sales === 0 ? (
              <p className="text-sm text-text-2">
                No hay ventas anteriores que cumplan las reglas actuales y no tengan sello
                {data.range.from || data.range.to ? " en ese rango" : ""}.
              </p>
            ) : (
              <>
                <p className="text-sm">
                  <strong className="tabular-nums">{data.totals.sales}</strong> venta{data.totals.sales === 1 ? "" : "s"} de{" "}
                  <strong className="tabular-nums">{data.totals.contacts}</strong> cliente{data.totals.contacts === 1 ? "" : "s"}{" "}
                  ({money(data.totals.amountCents, currency)}) cumple{data.totals.sales === 1 ? "" : "n"} las reglas de hoy y
                  no {data.totals.sales === 1 ? "tiene" : "tienen"} sello
                  {data.totals.firstDay && data.totals.lastDay
                    ? `, entre el ${dayLabel(data.totals.firstDay)} y el ${dayLabel(data.totals.lastDay)}`
                    : ""}
                  .
                </p>
                <ul className="divide-y rounded-md border text-sm">
                  {data.byMonth.map((m) => (
                    <li key={m.month} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="capitalize">{monthLabel(m.month)}</span>
                      <span className="tabular-nums text-text-2">
                        {m.sales} venta{m.sales === 1 ? "" : "s"} · {m.contacts} cliente{m.contacts === 1 ? "" : "s"} ·{" "}
                        {money(m.amountCents, currency)}
                      </span>
                    </li>
                  ))}
                </ul>
                {!confirming ? (
                  <Button type="button" size="sm" onClick={() => setConfirming(true)} disabled={busy}>
                    Otorgar estos sellos…
                  </Button>
                ) : (
                  <div className="space-y-2 rounded-md border border-warning-soft bg-warning-tint px-3 py-2.5 text-xs text-warning-text">
                    <p>
                      Se otorgará 1 sello a cada una de estas {data.totals.sales} venta{data.totals.sales === 1 ? "" : "s"},
                      de la más antigua a la más reciente (hasta 200 por vez). Las tarjetas de los clientes cambiarán y
                      pueden quedar con un premio disponible. No se envía ningún mensaje automático por esto, y cada
                      sello queda anotado como «Regularización retroactiva».
                    </p>
                    <div className="flex gap-2">
                      <Button type="button" size="sm" onClick={() => void regularize()} disabled={busy}>
                        {busy ? "Otorgando…" : "Confirmar y otorgar"}
                      </Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
                        Cancelar
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
            <p className="text-xs text-text-3">
              Mínimo usado: {data.minAmountCents > 0 ? money(data.minAmountCents, currency) : "sin mínimo"} · zona horaria{" "}
              {data.timezone}. Este conteo no cambia nada por sí solo: los sellos solo se otorgan si confirmas.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
