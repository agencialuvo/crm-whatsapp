"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  CONNECTOR_META,
  CONNECTOR_ORDER,
  type ConnectorId,
} from "@/lib/agenda-connectors";
import { ConnectorCredentials } from "@/components/settings/connector-credentials";
import { GoogleCalendarCard } from "@/components/settings/google-calendar-card";
import { TimeInput } from "@/components/ui/time-input";
import { DaysOffCard } from "@/components/settings/days-off-card";
import { MODALITY_LABELS, attendsOnline, type AttentionModality } from "@/lib/business-profile";

/**
 * 015 — Ajustes → Agenda: cuándo atiende el negocio y cómo se entrega la
 * reunión.
 */

type Interval = { start: string; end: string };
type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
type WeeklyHours = Partial<Record<DayKey, Interval[]>>;

type Settings = {
  weeklyHours: WeeklyHours;
  slotMinutes: number;
  bufferMinutes: number;
  minNoticeHours: number;
  maxDaysAhead: number;
  timezone: string;
  connector: ConnectorId;
  meetingLink: string | null;
  googleSync: boolean;
  googleSyncPhone: boolean;
  googleBusy: boolean;
};

const DAYS: { key: DayKey; label: string }[] = [
  { key: "mon", label: "Lunes" },
  { key: "tue", label: "Martes" },
  { key: "wed", label: "Miércoles" },
  { key: "thu", label: "Jueves" },
  { key: "fri", label: "Viernes" },
  { key: "sat", label: "Sábado" },
  { key: "sun", label: "Domingo" },
];

const DEFAULT_INTERVAL: Interval = { start: "09:00", end: "18:00" };

export function AgendaClient() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [slots, setSlots] = useState<{ label: string }[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Cómo atiende el negocio (Perfil del negocio): decide cuánto espacio ocupa la entrega de reuniones virtuales.
  const [modality, setModality] = useState<AttentionModality>("ambas");
  const [showVirtual, setShowVirtual] = useState(false);

  useEffect(() => {
    void (async () => {
      const [cfg, avail, prof] = await Promise.all([
        fetch("/api/calendar/settings").catch(() => null),
        fetch("/api/calendar/availability").catch(() => null),
        fetch("/api/settings/business-profile").catch(() => null),
      ]);
      if (prof?.ok) {
        const data = (await prof.json()) as { profile: { modality: AttentionModality } };
        setModality(data.profile.modality);
      }
      if (cfg?.ok) {
        const data = (await cfg.json()) as { settings: Settings };
        setSettings(data.settings);
      }
      if (avail?.ok) {
        const data = (await avail.json()) as { slots: { label: string }[] };
        setSlots(data.slots.slice(0, 5));
      } else {
        setSlots([]);
      }
    })();
  }, []);

  async function refreshPreview() {
    const res = await fetch("/api/calendar/availability").catch(() => null);
    if (!res?.ok) return setSlots([]);
    const data = (await res.json()) as { slots: { label: string }[] };
    setSlots(data.slots.slice(0, 5));
  }

  function patch(next: Partial<Settings>) {
    setSettings((s) => (s ? { ...s, ...next } : s));
    setSaved(false);
  }

  function toggleDay(day: DayKey) {
    if (!settings) return;
    const current = settings.weeklyHours[day];
    const weeklyHours = { ...settings.weeklyHours };
    if (current && current.length > 0) delete weeklyHours[day];
    else weeklyHours[day] = [{ ...DEFAULT_INTERVAL }];
    patch({ weeklyHours });
  }

  function setIntervalAt(day: DayKey, index: number, next: Partial<Interval>) {
    if (!settings) return;
    const intervals = [...(settings.weeklyHours[day] ?? [])];
    const current = intervals[index];
    if (!current) return;
    intervals[index] = { ...current, ...next };
    patch({ weeklyHours: { ...settings.weeklyHours, [day]: intervals } });
  }

  function addInterval(day: DayKey) {
    if (!settings) return;
    const intervals = [...(settings.weeklyHours[day] ?? [])];
    intervals.push({ start: "16:00", end: "18:00" });
    patch({ weeklyHours: { ...settings.weeklyHours, [day]: intervals } });
  }

  function removeInterval(day: DayKey, index: number) {
    if (!settings) return;
    const intervals = (settings.weeklyHours[day] ?? []).filter(
      (_, i) => i !== index
    );
    const weeklyHours = { ...settings.weeklyHours };
    if (intervals.length === 0) delete weeklyHours[day];
    else weeklyHours[day] = intervals;
    patch({ weeklyHours });
  }

  async function save() {
    if (!settings) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    const res = await fetch("/api/calendar/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        weeklyHours: settings.weeklyHours,
        slotMinutes: settings.slotMinutes,
        bufferMinutes: settings.bufferMinutes,
        minNoticeHours: settings.minNoticeHours,
        maxDaysAhead: settings.maxDaysAhead,
        timezone: settings.timezone.trim(),
        connector: settings.connector,
        meetingLink: settings.meetingLink?.trim()
          ? settings.meetingLink.trim()
          : null,
      }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setError(data?.error?.message ?? "No se pudo guardar");
      return;
    }
    const data = (await res.json()) as { settings: Settings };
    setSettings(data.settings);
    setSaved(true);
    void refreshPreview();
  }

  if (!settings) return <p className="text-sm text-text-3">Cargando…</p>;

  // Presencial: la entrega virtual se pliega, salvo que ya haya algo configurado (nunca se esconde una config en uso).
  const virtualOpen =
    attendsOnline(modality) || showVirtual || settings.connector !== "enlace-fijo" || !!settings.meetingLink?.trim();

  return (
    <div className="max-w-2xl space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Horario de atención</CardTitle>
          <CardDescription>
            En qué franjas puede agendarte un cliente. Las horas son las de tu
            zona; un día sin franjas está cerrado.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {DAYS.map((day) => {
            const intervals = settings.weeklyHours[day.key] ?? [];
            const open = intervals.length > 0;
            return (
              <div key={day.key} className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-3">
                <button
                  type="button"
                  onClick={() => toggleDay(day.key)}
                  className={cn(
                    "w-24 shrink-0 rounded-sm px-2 py-1 text-left text-sm font-medium transition-colors sm:mt-1",
                    open
                      ? "bg-brand-tint text-brand-text"
                      : "text-text-3 hover:bg-accent"
                  )}
                >
                  {day.label}
                </button>
                <div className="flex-1 space-y-1.5">
                  {!open && <span className="text-sm text-text-3">Cerrado</span>}
                  {intervals.map((iv, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <TimeInput
                        aria-label={`${day.label}: desde`}
                        value={iv.start}
                        onChange={(v) => setIntervalAt(day.key, i, { start: v })}
                        className="min-w-0 flex-1 sm:w-36 sm:flex-none"
                      />
                      <span className="text-text-3">a</span>
                      <TimeInput
                        aria-label={`${day.label}: hasta`}
                        value={iv.end}
                        onChange={(v) => setIntervalAt(day.key, i, { end: v })}
                        className="min-w-0 flex-1 sm:w-36 sm:flex-none"
                      />
                      <button
                        type="button"
                        onClick={() => removeInterval(day.key, i)}
                        className="text-sm text-text-3 hover:text-foreground"
                        aria-label="Quitar franja"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  {open && (
                    <button
                      type="button"
                      onClick={() => addInterval(day.key)}
                      className="text-xs text-brand-text hover:underline"
                    >
                      + otra franja
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Reglas de reserva</CardTitle>
          <CardDescription>
            Los horarios se calculan solos: según tu horario de atención, lo que dura cada servicio (Servicios →
            Duración) y las citas que ya tienes.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="buffer" required>Respiro entre citas (min)</Label>
            <Input
              id="buffer"
              type="number"
              min={0}
              max={120}
              value={settings.bufferMinutes}
              onChange={(e) => patch({ bufferMinutes: Number(e.target.value) })}
            />
            <p className="text-xs text-text-3">Tiempo libre entre una cita y la siguiente.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="notice" required>Aviso mínimo (horas)</Label>
            <Input
              id="notice"
              type="number"
              min={0}
              max={72}
              value={settings.minNoticeHours}
              onChange={(e) => patch({ minNoticeHours: Number(e.target.value) })}
            />
            <p className="text-xs text-text-3">Con cuánta anticipación, como mínimo, se puede reservar.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ahead" required>Se puede reservar con hasta (días)</Label>
            <Input
              id="ahead"
              type="number"
              min={1}
              max={60}
              value={settings.maxDaysAhead}
              onChange={(e) => patch({ maxDaysAhead: Number(e.target.value) })}
            />
            <p className="text-xs text-text-3">Hasta qué fecha futura se le ofrecen horarios al cliente.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="slot" required>Duración si no hay servicio (min)</Label>
            <Input
              id="slot"
              type="number"
              min={10}
              max={240}
              value={settings.slotMinutes}
              onChange={(e) => patch({ slotMinutes: Number(e.target.value) })}
            />
            <p className="text-xs text-text-3">Para citas sin servicio u oferta, o cuyo servicio no tiene duración.</p>
          </div>
          <div className="col-span-2 space-y-1">
            <p className="text-sm font-medium">Zona horaria activa</p>
            <p className="text-sm">{settings.timezone}</p>
            <p className="text-xs text-text-3">
              Es la del negocio y se cambia en un solo lugar:{" "}
              <Link href="/ajustes/negocio/perfil" className="underline underline-offset-2">
                Ajustes → Negocio → Perfil
              </Link>
              .
            </p>
          </div>
        </CardContent>
      </Card>

      <DaysOffCard onChanged={() => void refreshPreview()} />

      <Card>
        <CardHeader>
          <CardTitle>Próximos huecos</CardTitle>
          <CardDescription>
            Lo que se le ofrecería a un cliente ahora mismo. Se actualiza al guardar y al cerrar o reabrir días libres.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {slots === null && <p className="text-sm text-text-3">Calculando…</p>}
          {slots?.length === 0 && (
            <p className="text-sm text-text-3">
              Sin huecos: revisa el horario, el aviso mínimo o si ya está todo
              ocupado.
            </p>
          )}
          {slots && slots.length > 0 && (
            <ul className="space-y-1 text-sm">
              {slots.map((s, i) => (
                <li key={i}>{s.label}</li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {virtualOpen ? (
        <>
        <Card>
          <CardHeader>
            <CardTitle>Cómo se entrega la reunión</CardTitle>
            <CardDescription>
              El enlace fijo no depende de nadie. Los demás conectan con tu propia
              cuenta del proveedor y, si alguna vez falla, la cita se agenda igual
              y el enlace queda pendiente de reintentar.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {CONNECTOR_ORDER.map((id) => {
              const meta = CONNECTOR_META[id];
              const active = settings.connector === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => patch({ connector: id })}
                  className={cn(
                    "block w-full rounded-sm border px-3 py-2.5 text-left transition-colors",
                    active
                      ? "border-brand bg-brand-tint"
                      : "border-border hover:bg-accent"
                  )}
                >
                  <span
                    className={cn(
                      "block text-sm font-semibold",
                      active && "text-brand-text"
                    )}
                  >
                    {meta.label}
                    {!meta.external && (
                      <span className="ml-2 text-[11px] font-normal text-text-3">
                        sin dependencias
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-xs text-text-2">
                    {meta.description}
                  </span>
                </button>
              );
            })}
          </CardContent>
        </Card>

        {settings.connector === "enlace-fijo" && (
          <Card>
            <CardHeader>
              <CardTitle>Tu sala de siempre</CardTitle>
              <CardDescription>
                Se comparte tal cual al confirmar una cita. Si lo dejas vacío, las
                citas se agendan igual y sin enlace — nadie promete un enlace que
                no existe.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Input
                value={settings.meetingLink ?? ""}
                onChange={(e) => patch({ meetingLink: e.target.value })}
                placeholder="https://…  (opcional)"
              />
            </CardContent>
          </Card>
        )}
        </>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Cómo se entrega la reunión</CardTitle>
            <CardDescription>
              Tu negocio atiende de forma {MODALITY_LABELS[modality].toLowerCase()}, así que las reuniones por enlace no
              hacen falta y las citas se agendan sin enlace. Si alguna vez ofreces una llamada o videollamada, actívalo
              aquí.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button type="button" variant="outline" onClick={() => setShowVirtual(true)}>
              Configurar reuniones virtuales
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="flex items-center gap-3">
        <Button onClick={save} disabled={saving}>
          {saving ? "Guardando…" : "Guardar"}
        </Button>
        {saved && <span className="text-sm text-brand-text">Guardado</span>}
        {error && <span className="text-sm text-destructive">{error}</span>}
      </div>

      {/* Las credenciales se guardan por su cuenta, no con el botón de arriba:
          se validan contra el proveedor antes de tocar la base. */}
      {settings.connector === "zoom" && <ConnectorCredentials connector="zoom" />}

      {/* Paso 3: Google se conecta aquí aunque el conector sea otro, porque publicar las citas en el
          calendario ya no depende de Meet. */}
      <GoogleCalendarCard
        sync={{
          googleSync: settings.googleSync,
          googleSyncPhone: settings.googleSyncPhone,
          googleBusy: settings.googleBusy,
        }}
        meetSelected={settings.connector === "google"}
        onSyncSaved={(next) => setSettings((s) => (s ? { ...s, ...next } : s))}
      />
    </div>
  );
}
