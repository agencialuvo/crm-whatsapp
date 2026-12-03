"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { FlaskConical, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { cn } from "@/lib/utils";

type Readiness = {
  blocks: string[];
  warnings: string[];
  schedule: { today: number; next: string | null; nextBirthday: { date: string; contacts: number } | null };
};

function when(iso: string): string {
  return new Date(iso).toLocaleString("es-PE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function day(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("es-PE", { day: "numeric", month: "short", timeZone: "UTC" });
}

/**
 * Lo que hay que saber antes de encender un flujo (y mientras corre): qué impide enviarlo, qué conviene revisar, qué
 * tiene programado hoy y cuándo es lo próximo. Con «Probar con un número» y el acceso a sus envíos pendientes.
 */
export function FlowReadinessPanel({ flowId, reloadKey }: { flowId: string; reloadKey: string }) {
  const [data, setData] = useState<Readiness | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let alive = true;
    apiFetch<Readiness>(`/api/automations/${flowId}/readiness`)
      .then((r) => alive && setData(r))
      .catch(() => alive && setData(null));
    return () => {
      alive = false;
    };
  }, [flowId, reloadKey]);

  return (
    <div className="mt-4 space-y-3 border-t pt-4 text-sm">
      {data && data.blocks.length > 0 && (
        <div role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-danger-text">
          <p className="font-medium">No se puede encender todavía:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
            {data.blocks.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      {data && data.warnings.length > 0 && (
        <div className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
          <ul className="list-disc space-y-0.5 pl-5">
            {data.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-text-3">
          {data ? (
            <>
              Programados hoy: <span className="font-medium text-text-2">{data.schedule.today}</span>
              {" · "}Próxima ejecución: <span className="font-medium text-text-2">{data.schedule.next ? when(data.schedule.next) : "ninguna"}</span>
              {data.schedule.nextBirthday && (
                <>
                  {" · "}Próximos saludos: <span className="font-medium text-text-2">{day(data.schedule.nextBirthday.date)}</span> (
                  {data.schedule.nextBirthday.contacts} cliente{data.schedule.nextBirthday.contacts === 1 ? "" : "s"})
                </>
              )}
            </>
          ) : (
            "Cargando lo programado…"
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/automatizaciones/pendientes?flujo=${flowId}`} className="text-xs underline">
            Envíos pendientes
          </Link>
          <Button variant="outline" size="sm" onClick={() => setTesting(true)}>
            <FlaskConical className="h-4 w-4" aria-hidden />
            Probar con un número
          </Button>
        </div>
      </div>
      {testing && <TestSendDialog flowId={flowId} onClose={() => setTesting(false)} />}
    </div>
  );
}

type ContactHit = { id: string; name: string; phone: string | null };

function TestSendDialog({ flowId, onClose }: { flowId: string; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ContactHit[]>([]);
  const [picked, setPicked] = useState<ContactHit | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      apiFetch<{ contacts: ContactHit[] }>(`/api/contacts?q=${encodeURIComponent(q)}`)
        .then((r) => alive && setHits(r.contacts.slice(0, 8)))
        .catch(() => alive && setHits([]));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query]);

  async function send() {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/automations/${flowId}/test`, { method: "POST", json: { contactId: picked.id } });
      setDone(picked.name);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Probar con un número" description="Envía solo el primer mensaje del flujo, con datos de muestra." onClose={onClose} busy={busy} size="md">
      {done ? (
        <div className="space-y-4">
          <p role="status" className="rounded-md border border-success-soft bg-success-tint px-3 py-2 text-sm text-success-text">
            Prueba enviada a {done}. Revisa cómo llegó en su WhatsApp.
          </p>
          <div className="flex justify-end">
            <Button onClick={onClose}>Cerrar</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <label htmlFor="flow-test-search" className="mb-1 block text-sm font-medium">
              Contacto de prueba
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-3" aria-hidden />
              <Input
                id="flow-test-search"
                className="pl-8"
                value={query}
                placeholder="Tu propio contacto u otro de confianza…"
                autoComplete="off"
                disabled={busy}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPicked(null);
                }}
              />
            </div>
            {hits.length > 0 && (
              <ul aria-label="Resultados" className="mt-2 max-h-52 divide-y overflow-y-auto rounded-md border">
                {hits.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setPicked(c)}
                      aria-pressed={picked?.id === c.id}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-accent",
                        picked?.id === c.id && "bg-brand-tint text-brand-text"
                      )}
                    >
                      <span className="min-w-0 truncate font-medium">{c.name}</span>
                      {c.phone && <span className="shrink-0 text-xs text-text-3">{c.phone}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <p className="text-xs text-text-3">
            No arranca el flujo ni queda en su historial. Funciona con el flujo apagado. Una plantilla llega siempre; texto libre
            o un adjunto, solo si ese contacto te escribió en las últimas 24 h. Las plantillas de marketing tienen costo.
          </p>
          <ModalFooter error={error}>
            <Button onClick={() => void send()} disabled={!picked || busy}>
              {busy ? "Enviando…" : picked ? `Enviar prueba a ${picked.name}` : "Elige un contacto"}
            </Button>
            <Button variant="outline" onClick={onClose} disabled={busy}>
              Cancelar
            </Button>
          </ModalFooter>
        </div>
      )}
    </Modal>
  );
}
