"use client";

import { useState } from "react";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { Section } from "@/components/results/section";
import { MIN_CYCLE_INTERVALS, MIN_GROUP_INTERVALS, MIN_OWN_INTERVALS, type ReminderClientDto, type RemindConfigDto, type RepurchaseDto } from "@/lib/salon/insights";
import {
  REMINDER_COOLDOWN_MAX,
  REMINDER_COOLDOWN_MIN,
  REPURCHASE_EXAMPLE_MESSAGE,
  REPURCHASE_VARIABLES,
  type RepurchaseSettings,
} from "@/lib/salon/repurchase-reminder";
import { cn } from "@/lib/utils";
import { SearchSelect } from "@/components/ui/search-select";

/**
 * Panel — métricas de negocio: cada cuántos días vuelve un cliente. Las cuentas son de `src/lib/salon/insights.ts`; aquí solo se pintan.
 * «Recordar» ya no abre un enlace a ciegas: lo pide al servidor (`/api/negocio/recompra/recordar`), que aplica las reglas,
 * deja el registro y envía por el motor de Automatizaciones (o, sin flujo, entrega el enlace de WhatsApp ya registrado).
 */

const plural = (n: number, one: string, other: string) => `${n} ${n === 1 ? one : other}`;

/* ------------------------------ ciclo de recompra ------------------------------ */

const daysLabel = (n: number) => `${n % 1 === 0 ? n : n.toFixed(1)} ${n === 1 ? "día" : "días"}`;

/** dd/mm de AAAA-MM-DD. */
const shortDay = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;

function Counter({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="min-w-0 rounded-md border bg-subtle px-3 py-2">
      <p className="text-xs font-medium text-text-2">{label}</p>
      <p className={cn("mt-0.5 text-lg font-semibold tabular-nums", tone)}>{value}</p>
    </div>
  );
}

type RemindResponse =
  | { channel: "engine"; queued: true; flowId: string }
  | { channel: "wa_link"; url: string; note?: string }
  | { channel: "none"; reason: string; message: string };

export function RepurchaseCard({
  cycle,
  loading,
  onChanged,
}: {
  cycle: RepurchaseDto | null;
  loading: boolean;
  /** Algo cambió en el servidor (se registró un recordatorio o se guardaron los ajustes): el Panel vuelve a pedir los datos. */
  onChanged?: () => void;
}) {
  const has = cycle !== null && cycle.avgDays !== null && cycle.medianDays !== null;
  const remind = cycle?.remind ?? null;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** El enlace de WhatsApp del último «Recordar»: queda a la vista por si el navegador bloqueó la ventana. */
  const [waLink, setWaLink] = useState<string | null>(null);

  async function send(c: ReminderClientDto) {
    setBusyId(c.id);
    setNotice(null);
    setWaLink(null);
    try {
      const r = await apiFetch<RemindResponse>("/api/negocio/recompra/recordar", { method: "POST", json: { contactId: c.id } });
      if (r.channel === "engine") setNotice(`Recordatorio de ${c.name} en cola: sale por tu flujo (respeta bajas, topes y la ventana de 24 h).`);
      else if (r.channel === "wa_link") {
        // Tras esperar al servidor, el navegador puede bloquear la ventana. Con `noopener` no habría cómo saberlo, así
        // que se abre sin él y se corta `opener` aquí.
        const opened = window.open(r.url, "_blank");
        if (opened) opened.opener = null;
        setWaLink(r.url);
        const what = opened
          ? `Se abrió WhatsApp para ${c.name} y quedó registrado.`
          : `Quedó registrado para ${c.name}, pero el navegador bloqueó la ventana: ábrela con «Abrir WhatsApp».`;
        setNotice(`${r.note ? `${r.note} ` : ""}${what} No hay confirmación de entrega.`);
      } else setNotice(`${c.name}: ${r.message}`);
      onChanged?.();
    } catch (err) {
      setNotice(describeError(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Section
      title="Ciclo de recompra"
      hint="Cada cuántos días vuelve un cliente, con todo su historial."
      loading={loading}
      hasData={cycle !== null}
      empty={cycle !== null && !has}
      emptyText="Todavía no hay clientes con 2 o más visitas para medir su ciclo. Cobra con el cliente identificado para empezar."
      right={
        remind ? (
          <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)} aria-label="Ajustes de los recordatorios">
            <Settings2 className="h-4 w-4" aria-hidden />
          </Button>
        ) : undefined
      }
    >
      {cycle && has && (
        <div className="space-y-3">
          <div>
            <p className="text-2xl font-semibold tabular-nums">Cada {daysLabel(cycle.avgDays!)}</p>
            <p className="mt-0.5 text-xs text-text-3">
              promedio · lo típico (mediana) es {daysLabel(cycle.medianDays!)} · {plural(cycle.clients, "cliente", "clientes")} con
              2 o más visitas ({plural(cycle.intervals, "intervalo", "intervalos")})
            </p>
          </div>

          {!cycle.reliable ? (
            <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
              Aún hay pocos datos: con al menos {MIN_CYCLE_INTERVALS} intervalos entre visitas el ciclo es fiable y empiezan los
              avisos de a quién recordarle.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2.5">
                <Counter label="Por vencer" value={cycle.reminders.soon} />
                <Counter label="Ya les toca" value={cycle.reminders.due} tone="text-warning-text" />
                <Counter label="Perdidos" value={cycle.reminders.lost} tone="text-danger-text" />
              </div>
              <details className="group text-[11px] text-text-3" data-testid="cycle-how">
                <summary className="cursor-pointer select-none font-medium text-text-2 hover:text-text">
                  ¿Cómo se calcula cada estado y cada ciclo?
                </summary>
                <div className="mt-1.5 space-y-1.5">
                  <p>
                    <strong className="font-semibold">Por vencer</strong>: va por el 80 % de su ciclo ·{" "}
                    <strong className="font-semibold">Ya les toca</strong>: pasó su ciclo ·{" "}
                    <strong className="font-semibold">Perdidos</strong>: pasó el doble (eso ya es reconquista, no recordatorio).
                  </p>
                  <p data-testid="cycle-levels-note">
                    El ciclo de cada cliente sale de lo más personal a lo más general: su propio ciclo (con {MIN_OWN_INTERVALS} o más
                    intervalos), el de su servicio habitual (con {MIN_GROUP_INTERVALS} o más intervalos entre quienes lo repiten) o el
                    del negocio. Hoy:{" "}
                    {plural(cycle.cycleLevels.own, "cliente con ciclo propio", "clientes con ciclo propio")},{" "}
                    {plural(cycle.cycleLevels.group, "con el de su servicio", "con el de su servicio")} y{" "}
                    {plural(cycle.cycleLevels.global, "con el del negocio", "con el del negocio")}. Quien solo vino una vez aún no
                    tiene ciclo.
                  </p>
                  {(cycle.cleaning.promoVisits > 0 || cycle.cleaning.shortVisits > 0 || cycle.cleaning.outlierIntervals > 0) && (
                    <p data-testid="cycle-cleaning-note">
                      Para medir la frecuencia real no cuentan: {plural(cycle.cleaning.promoVisits, "visita con descuento de cumpleaños", "visitas con descuento de cumpleaños")}
                      , {plural(cycle.cleaning.shortVisits, "repetición", "repeticiones")} a 3 días o menos y{" "}
                      {plural(cycle.cleaning.outlierIntervals, "intervalo extremo", "intervalos extremos")}.
                    </p>
                  )}
                </div>
              </details>
              {remind && <ModeNote remind={remind} />}
              {notice && (
                <p className="rounded-md border bg-subtle px-3 py-2 text-xs text-text-2" role="status" data-testid="repurchase-notice">
                  {notice}
                  {waLink && (
                    <>
                      {" "}
                      <a href={waLink} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary underline">
                        Abrir WhatsApp
                      </a>
                    </>
                  )}
                </p>
              )}

              {cycle.reminders.list.length > 0 && (
                <ul className="divide-y" aria-label="Clientes a quienes recordarles">
                  {cycle.reminders.list.map((c) => {
                    const held = c.reminder?.holding === true;
                    return (
                      <li key={c.id} className="flex items-center gap-3 py-2" data-testid="repurchase-row">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{c.name}</p>
                          <p className="text-xs leading-snug text-text-3">
                            hace {daysLabel(c.daysSince)} · {c.status === "due" ? "ya le toca volver" : "le toca pronto"} ·{" "}
                            {cycleSourceLabel(c)}: {daysLabel(c.cycleDays)}
                          </p>
                          {c.reminder && (
                            <p className="text-xs leading-snug text-text-3" data-testid="repurchase-reminded">
                              {reminderLine(c.reminder)}
                            </p>
                          )}
                        </div>
                        {remind?.remindable && !held && (
                          <button
                            type="button"
                            onClick={() => void send(c)}
                            disabled={busyId !== null}
                            className="shrink-0 rounded-md border px-2.5 py-1.5 text-xs font-semibold text-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                            aria-label={`Recordarle a ${c.name}`}
                          >
                            {busyId === c.id ? "Enviando…" : "Recordar"}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      )}
      {settingsOpen && remind && (
        <SettingsModal
          onClose={() => setSettingsOpen(false)}
          onSaved={() => {
            setSettingsOpen(false);
            onChanged?.();
          }}
        />
      )}
    </Section>
  );
}

/** El último recordatorio en palabras, según en qué quedó. */
function reminderLine(r: NonNullable<ReminderClientDto["reminder"]>): string {
  const day = shortDay(r.day);
  if (r.state === "failed") return `No salió el envío del ${day} · puedes reintentar`;
  const again = r.holding ? "" : " · puede recordarse de nuevo";
  if (r.state === "queued") return `En cola desde el ${day} por tu flujo${again}`;
  return `Recordado el ${day} ${r.channel === "engine" ? "por tu flujo" : "por WhatsApp (enlace)"}${again}`;
}

/** De dónde salió el ciclo de un cliente, en palabras (neutro de rubro: «servicio» sirve para un corte, un plan o una consulta). */
function cycleSourceLabel(c: ReminderClientDto): string {
  if (c.cycleSource === "own") return "ciclo propio";
  if (c.cycleSource === "group") return c.cycleGroup ? `ciclo del servicio «${c.cycleGroup}»` : "ciclo del servicio";
  return "ciclo del negocio";
}

/** Cómo sale «Recordar» hoy y los frenos, para que nadie adivine qué pasa al pulsarlo. */
function ModeNote({ remind }: { remind: RemindConfigDto }) {
  return (
    <p className="text-[11px] text-text-3" data-testid="repurchase-mode">
      {remind.flowName
        ? `«Recordar» envía con tu flujo «${remind.flowName}»: respeta bajas, topes de mensajes y la ventana de 24 h. A quien no tiene chat se le abre solo si todo el flujo son plantillas aprobadas.`
        : "Sin flujo elegido, «Recordar» abre WhatsApp con un mensaje y lo deja registrado (no confirma la entrega)."}{" "}
      A cada cliente se le recuerda una vez por ausencia y no antes de {plural(remind.cooldownDays, "día", "días")}.
      {remind.autoEnabled ? " El envío automático está encendido." : ""}
      {!remind.remindable ? " Estás viendo un periodo pasado: para recordar, elige un rango que llegue hasta hoy." : ""}
    </p>
  );
}

type SettingsResponse = { settings: RepurchaseSettings; engine: boolean; flows: { id: string; name: string }[] };

/** Ajustes: flujo con que se recuerda, enfriamiento y envío automático. */
function SettingsModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [draft, setDraft] = useState<RepurchaseSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  if (!loaded) {
    setLoaded(true);
    apiFetch<SettingsResponse>("/api/negocio/recompra/ajustes")
      .then((r) => {
        setData(r);
        setDraft(r.settings);
      })
      .catch((err) => setError(describeError(err)));
  }

  const set = <K extends keyof RepurchaseSettings>(k: K, v: RepurchaseSettings[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const int = (v: string, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/api/negocio/recompra/ajustes", { method: "PUT", json: draft });
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Ajustes de los recordatorios" onClose={onClose} busy={busy} size="sm">
      {!draft || !data ? (
        <p className="py-4 text-sm text-text-3">{error ?? "Cargando…"}</p>
      ) : (
        <div className="space-y-4 text-sm">
          <div className="space-y-1.5">
            <label className="block font-medium" htmlFor="repurchase-flow">
              Flujo con que se recuerda
            </label>
            {!data.engine ? (
              <p className="text-xs text-text-3">El módulo de Automatizaciones no está disponible: «Recordar» abre WhatsApp y lo registra.</p>
            ) : data.flows.length === 0 ? (
              <p className="text-xs text-text-3">
                Crea y enciende un flujo con disparador «Manual» cuyo primer mensaje sea una plantilla aprobada (si todos son plantillas, también llega a quien no tiene chat). Variables:{" "}
                {REPURCHASE_VARIABLES.map((v) => v.key).join(", ")}. Ejemplo: «{REPURCHASE_EXAMPLE_MESSAGE}»
              </p>
            ) : (
              <SearchSelect
                id="repurchase-flow"
                value={draft.flowId ?? ""}
                onChange={(value) => set("flowId", value || null)}
                options={data.flows.map((f) => ({ value: f.id, label: f.name }))}
                emptyLabel="Sin flujo (abrir WhatsApp)"
                searchPlaceholder="Buscar flujo…"
              />
            )}
          </div>
          <label className="block space-y-1">
            <span className="block text-xs font-medium">No recordar de nuevo antes de (días)</span>
            <Input
              type="number"
              min={REMINDER_COOLDOWN_MIN}
              max={REMINDER_COOLDOWN_MAX}
              value={draft.cooldownDays}
              onChange={(e) => set("cooldownDays", int(e.target.value, REMINDER_COOLDOWN_MIN, REMINDER_COOLDOWN_MAX))}
            />
          </label>
          <div className="flex items-center justify-between gap-3">
            <span>
              <span className="font-medium">Enviar en automático</span>
              <span className="block text-xs text-text-3">Una vez al día, a quien ya le toca, con el flujo elegido.</span>
            </span>
            <Switch checked={draft.autoEnabled} onCheckedChange={(v) => set("autoEnabled", v)} label="Recordatorio automático" />
          </div>
          {draft.autoEnabled && (
            <>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs">También a quienes están «por vencer»</span>
                <Switch checked={draft.includeSoon} onCheckedChange={(v) => set("includeSoon", v)} label="Incluir por vencer" size="sm" />
              </div>
              <label className="block space-y-1">
                <span className="block text-xs font-medium">Desde la hora</span>
                <Input type="number" min={0} max={23} value={draft.sendHour} onChange={(e) => set("sendHour", int(e.target.value, 0, 23))} />
              </label>
            </>
          )}
        </div>
      )}
      <ModalFooter error={draft ? error : null}>
        <Button variant="outline" onClick={onClose} disabled={busy}>
          Cancelar
        </Button>
        <Button onClick={() => void save()} disabled={busy || !draft || (draft.autoEnabled && !draft.flowId)}>
          {busy ? "Guardando…" : "Guardar"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
