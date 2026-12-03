"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { MISSED_KIND_LABEL, MISSED_MAX_PER_SEND, type MissedSendDto } from "@/lib/missed-sends";

type SendResult = { sent: { id: string; contactName: string }[]; skipped: { id: string; reason: string }[] };

function dateLabel(iso: string | null): string {
  if (!iso) return "";
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("es-PE", { day: "numeric", month: "short", timeZone: "UTC" });
}

/**
 * «Envíos pendientes»: lo que una automatización no entregó, por qué, qué hacer y, si hoy se puede, «Enviar ahora».
 * Nada sale sin confirmar: la confirmación dice a quiénes y qué plantilla saldrá. El servidor vuelve a revisar todo.
 */
export function PendingSendsClient({ flowId }: { flowId: string | null }) {
  const [items, setItems] = useState<MissedSendDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await apiFetch<{ items: MissedSendDto[] }>(`/api/automations/pending${flowId ? `?flowId=${encodeURIComponent(flowId)}` : ""}`);
      setItems(r.items);
      setPicked((prev) => new Set([...prev].filter((id) => r.items.some((i) => i.id === id && !i.block))));
    } catch (err) {
      setError(describeError(err));
    }
  }, [flowId]);

  useEffect(() => {
    void load();
  }, [load]);

  const sendable = useMemo(() => (items ?? []).filter((i) => !i.block), [items]);
  const chosen = useMemo(() => sendable.filter((i) => picked.has(i.id)), [sendable, picked]);

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < MISSED_MAX_PER_SEND) next.add(id);
      return next;
    });
  }

  async function send() {
    setBusy(true);
    setSendError(null);
    try {
      const r = await apiFetch<SendResult>("/api/automations/pending", {
        method: "POST",
        json: { ids: chosen.map((i) => i.id), confirm: true },
      });
      setResult(r);
      setConfirming(false);
      setPicked(new Set());
      await load();
    } catch (err) {
      setSendError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-text-2">
        Mensajes de automatizaciones que no se entregaron. Nada se reenvía solo: elige a quién y confirma. El saludo de
        cumpleaños solo se puede enviar el mismo día que tocaba, y a quien no tiene chat solo con su consentimiento y
        plantillas aprobadas.
      </p>
      {flowId && (
        <p className="text-xs text-text-3">
          Mostrando un solo flujo. <Link href="/automatizaciones/pendientes" className="underline">Ver todos</Link>
        </p>
      )}
      {result && (
        <div role="status" className="rounded-md border border-success-soft bg-success-tint px-3 py-2 text-sm text-success-text">
          {result.sent.length > 0
            ? `Enviado a ${result.sent.length} cliente${result.sent.length === 1 ? "" : "s"}. Lo que pase con cada envío lo ves en el Historial del flujo.`
            : "No se envió nada."}
          {result.skipped.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-xs">
              {result.skipped.map((s) => (
                <li key={s.id}>{(items ?? []).find((i) => i.id === s.id)?.contactName ?? "Cliente"}: {s.reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {items === null && !error && <p className="text-sm text-text-3">Cargando…</p>}
      {items && items.length === 0 && <p className="text-sm text-text-3">No hay envíos pendientes.</p>}

      {items && items.length > 0 && (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-text-3">
              {items.length} pendiente{items.length === 1 ? "" : "s"} · {sendable.length} se pueden enviar hoy
            </p>
            <Button onClick={() => setConfirming(true)} disabled={chosen.length === 0}>
              <Send className="h-4 w-4" aria-hidden />
              Enviar ahora{chosen.length > 0 ? ` (${chosen.length})` : ""}
            </Button>
          </div>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b bg-subtle text-left text-xs font-semibold text-text-2">
                  <th className="w-10 px-3 py-2" />
                  <th className="px-3 py-2">Cliente</th>
                  <th className="px-3 py-2">Flujo</th>
                  <th className="px-3 py-2">Por qué no salió</th>
                  <th className="px-3 py-2">Qué saldría</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {items.map((i) => (
                  <tr key={i.id} className={i.block ? "text-text-3" : undefined}>
                    <td className="px-3 py-2 align-top">
                      <input
                        type="checkbox"
                        aria-label={`Elegir a ${i.contactName}`}
                        checked={picked.has(i.id)}
                        disabled={!!i.block || busy}
                        onChange={() => toggle(i.id)}
                        className="accent-primary"
                      />
                    </td>
                    <td className="px-3 py-2 align-top">
                      <span className="font-medium">{i.contactName}</span>
                      {i.phone && <span className="block text-xs text-text-3">{i.phone}</span>}
                    </td>
                    <td className="px-3 py-2 align-top">
                      <Link href={`/automatizaciones/${i.flowId}`} className="hover:underline">
                        {i.flowName}
                      </Link>
                      <span className="block text-xs text-text-3">
                        {MISSED_KIND_LABEL[i.kind]}
                        {i.date ? ` · ${dateLabel(i.date)}` : ""}
                      </span>
                    </td>
                    <td className="px-3 py-2 align-top">
                      <span>{i.reason}</span>
                      {i.action && <span className="block text-xs text-text-3">Qué hacer: {i.action}</span>}
                    </td>
                    <td className="px-3 py-2 align-top">
                      {i.block ? (
                        <span className="text-xs">{i.blockText}</span>
                      ) : (
                        <>
                          <span>{i.willSend}</span>
                          {i.opensChat && <span className="block text-xs text-text-3">Abre el chat (aceptó recibir WhatsApp)</span>}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {confirming && (
        <Modal title="¿Enviar ahora?" onClose={() => setConfirming(false)} busy={busy} size="md">
          <div className="space-y-3 text-sm">
            <p>
              Se enviará a {chosen.length} cliente{chosen.length === 1 ? "" : "s"}. Cada uno recibe el mensaje una sola vez,
              aunque vuelvas a pulsar.
            </p>
            <ul className="max-h-60 divide-y overflow-y-auto rounded-md border">
              {chosen.map((i) => (
                <li key={i.id} className="px-3 py-2">
                  <span className="font-medium">{i.contactName}</span>
                  <span className="block text-xs text-text-3">
                    {i.flowName} · {i.willSend}
                    {i.opensChat ? " · abre el chat" : ""}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-text-3">
              Se respetan las bajas, el tope de mensajes por contacto y la ventana de 24 h. Las plantillas de marketing tienen
              costo en WhatsApp.
            </p>
          </div>
          <ModalFooter error={sendError}>
            <Button onClick={() => void send()} disabled={busy || chosen.length === 0}>
              {busy ? "Enviando…" : "Sí, enviar"}
            </Button>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
              Cancelar
            </Button>
          </ModalFooter>
        </Modal>
      )}
    </div>
  );
}
