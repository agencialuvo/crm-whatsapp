"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { MediaImageField } from "@/components/medios/media-field";
import type { ImagenElegida } from "@/components/medios/media-picker";
import { Field, MoneyInput, sanitizeDecimal } from "@/components/negocio/fields";
import { PeruPhoneInput } from "@/components/settings/peru-phone-input";
import { apiFetch, describeError } from "@/components/negocio/api";
import { ModalFooter } from "@/components/negocio/modal";
import {
  DURATION_PRESETS,
  EVENT_LIMITS,
  MODALITY_LABEL,
  NOTICE_PRESETS,
  PRICING_LABEL,
  slugify,
  type EventAssignment,
  type EventModality,
  type EventPricingMode,
  type EventTypeView,
} from "@/lib/event-types";
import type { EventServiceRef } from "@/server/agenda/event-types";
import { money } from "@/lib/salon/format";
import { EventQuestionsEditor } from "@/components/citas/event-questions-editor";
import { EventHoursEditor, STARTER_HOURS } from "@/components/citas/event-hours-editor";
import { eventHoursIssue, type EventHours } from "@/lib/event-hours";
import { questionIssues, type EventQuestion } from "@/lib/event-form";
import { cn } from "@/lib/utils";

export type Refs = {
  staff: { id: string; name: string }[];
  services: EventServiceRef[];
  /** Del Perfil del negocio: valor inicial de un evento NUEVO (editarlo aquí no cambia el Perfil). */
  profile?: { address: string; phone: string };
  /** Duración estándar de la agenda: la de un servicio que no trae la suya. */
  slotMinutes?: number;
};

export const COLORS = ["#0d5bff", "#16a34a", "#f59e0b", "#e11d48", "#9333ea", "#0891b2", "#64748b"];

/** El formulario trabaja con texto (lo que se teclea); `toPayload` lo convierte a lo que acepta la API. */
export type Draft = {
  name: string;
  slug: string;
  slugTouched: boolean;
  description: string;
  color: string | null;
  status: "active" | "paused";
  modality: EventModality;
  locationText: string;
  meetingUrl: string;
  callPhone: string;
  durationMinutes: string;
  bufferBeforeMinutes: string;
  bufferAfterMinutes: string;
  minNoticeMinutes: string;
  maxAdvanceDays: string;
  limitDaily: boolean;
  dailyBookingLimit: string;
  assignmentMode: EventAssignment;
  staffId: string;
  serviceId: string;
  pricingMode: EventPricingMode;
  price: string;
  questions: EventQuestion[];
  allowClientCancel: boolean;
  allowClientReschedule: boolean;
  selfServiceCutoffMinutes: string;
  paymentInstructions: string;
  paymentHoldMinutes: string;
  /** Paso B: portada opcional (imagen de la biblioteca de Medios). */
  cover: ImagenElegida | null;
  /** Paso C: `business` = el horario del negocio (lo de siempre); `custom` = días y franjas propios. */
  hoursMode: "business" | "custom";
  hours: EventHours;
};

export function draftOf(e: EventTypeView | null, profile?: Refs["profile"]): Draft {
  return {
    name: e?.name ?? "",
    slug: e?.slug ?? "",
    slugTouched: !!e,
    description: e?.description ?? "",
    color: e?.color ?? COLORS[0]!,
    status: e?.status ?? "active",
    modality: e?.modality ?? "in_person",
    locationText: e ? (e.locationText ?? "") : (profile?.address ?? ""),
    meetingUrl: e?.meetingUrl ?? "",
    callPhone: e ? (e.callPhone ?? "") : (profile?.phone ?? ""),
    durationMinutes: String(e?.durationMinutes ?? 30),
    bufferBeforeMinutes: String(e?.bufferBeforeMinutes ?? 0),
    bufferAfterMinutes: String(e?.bufferAfterMinutes ?? 0),
    minNoticeMinutes: String(e?.minNoticeMinutes ?? 120),
    maxAdvanceDays: String(e?.maxAdvanceDays ?? 30),
    limitDaily: e?.dailyBookingLimit != null,
    dailyBookingLimit: String(e?.dailyBookingLimit ?? 5),
    assignmentMode: e?.assignmentMode ?? "auto",
    staffId: e?.staffId ?? "",
    serviceId: e?.serviceId ?? "",
    pricingMode: e?.pricingMode ?? "free",
    price: e && e.priceCents > 0 ? (e.priceCents / 100).toFixed(2) : "",
    questions: e?.questions ?? [],
    allowClientCancel: e?.allowClientCancel ?? true,
    allowClientReschedule: e?.allowClientReschedule ?? true,
    selfServiceCutoffMinutes: String(e?.selfServiceCutoffMinutes ?? 1440),
    paymentInstructions: e?.paymentInstructions ?? "",
    paymentHoldMinutes: String(e?.paymentHoldMinutes ?? 15),
    hoursMode: e?.customHours ? "custom" : "business",
    hours: e?.customHours ?? {},
    cover: e?.coverMediaId && e.coverUrl ? { id: e.coverMediaId, url: e.coverUrl } : null,
  };
}

export const num = (t: string): number => (t.trim() === "" ? Number.NaN : Number(t.trim()));

export function toPayload(d: Draft, currency: string): Record<string, unknown> {
  const cents = Math.round(Number(d.price || 0) * 100);
  return {
    name: d.name,
    ...(d.slug.trim() && { slug: d.slug.trim() }),
    description: d.description.trim() || null,
    color: d.color,
    status: d.status,
    modality: d.modality,
    locationText: d.modality === "in_person" ? d.locationText.trim() || null : null,
    meetingUrl: d.modality === "video_call" ? d.meetingUrl.trim() || null : null,
    callPhone: d.modality === "call_whatsapp" ? d.callPhone.trim() || null : null,
    durationMinutes: num(d.durationMinutes),
    bufferBeforeMinutes: num(d.bufferBeforeMinutes),
    bufferAfterMinutes: num(d.bufferAfterMinutes),
    minNoticeMinutes: num(d.minNoticeMinutes),
    maxAdvanceDays: num(d.maxAdvanceDays),
    dailyBookingLimit: d.limitDaily ? num(d.dailyBookingLimit) : null,
    assignmentMode: d.assignmentMode,
    staffId: d.assignmentMode === "specific" ? d.staffId || null : null,
    serviceId: d.serviceId || null,
    pricingMode: d.pricingMode,
    priceCents: d.pricingMode === "free" ? 0 : cents,
    currency,
    questions: d.questions.map((q) => ({ ...q, label: q.label.trim() })),
    allowClientCancel: d.allowClientCancel,
    allowClientReschedule: d.allowClientReschedule,
    selfServiceCutoffMinutes: num(d.selfServiceCutoffMinutes),
    paymentInstructions: d.pricingMode === "free" ? null : d.paymentInstructions.trim() || null,
    paymentHoldMinutes: num(d.paymentHoldMinutes),
    coverMediaId: d.cover?.id ?? null,
    customHours: d.hoursMode === "custom" ? d.hours : null,
  };
}

/** Atajos del tiempo que se le guarda el horario a quien está pagando. */
export const HOLD_PRESETS: readonly { minutes: number; label: string }[] = [
  { minutes: 10, label: "10 min" },
  { minutes: 15, label: "15 min" },
  { minutes: 30, label: "30 min" },
  { minutes: 60, label: "1 hora" },
];

/** Atajos del plazo para que el cliente cambie su cita (el servidor acepta cualquier valor dentro del rango). */
export const CUTOFF_PRESETS: readonly { minutes: number; label: string }[] = [
  { minutes: 0, label: "Hasta que empiece" },
  { minutes: 120, label: "2 horas" },
  { minutes: 720, label: "12 horas" },
  { minutes: 1440, label: "1 día" },
  { minutes: 2880, label: "2 días" },
];

/** Chips de selección única (el sistema no usa el desplegable nativo: ver la regla de desplegables). */
export function Chips<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "min-h-9 rounded-full border px-3 text-sm transition-colors",
            o.value === value ? "border-primary bg-primary text-primary-foreground" : "border-border-strong hover:border-foreground"
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-3 border-t pt-4 first:border-t-0 first:pt-0">
      <legend className="mb-1 text-[13px] font-bold uppercase tracking-wide text-text-3">{title}</legend>
      {children}
    </fieldset>
  );
}

/**
 * El formulario de un evento, SIN marco: vive dentro del panel de «Recursos» (misma página que el listado), no en una
 * ventana. Conserva todo lo de los Pasos 1–4 (qué es, cómo se atiende, tiempos, quién atiende, cobro, preguntas y
 * cambios del cliente). Avisa si hay cambios sin guardar para que el listado no los pierda sin preguntar.
 */
export function EventEditor({
  event,
  refs,
  currency,
  onClose,
  onSaved,
  onDirtyChange,
}: {
  event: EventTypeView | null;
  refs: Refs;
  currency: string;
  onClose: () => void;
  onSaved: (saved: EventTypeView) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [d, setD] = useState<Draft>(() => draftOf(event, refs.profile));
  const [initial] = useState(() => JSON.stringify(draftOf(event, refs.profile)));
  // Un evento viejo con texto libre en el teléfono («Te llamamos…») conserva su campo de texto; el resto usa el celular estándar.
  const [freeTextPhone] = useState(() => !!event?.callPhone && !/^[+\d\s().-]+$/.test(event.callPhone));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));

  const dirty = JSON.stringify(d) !== initial;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const staffOptions = useMemo(() => refs.staff.map((s) => ({ value: s.id, label: s.name })), [refs.staff]);
  // Un servicio ya vinculado que se desactivó o archivó no está entre los vigentes: se muestra igual (y avisado) para que se vea y se pueda cambiar.
  const linkedGone = !!event?.serviceId && !refs.services.some((s) => s.id === event.serviceId);
  const serviceOptions = useMemo(
    () => [
      { value: "", label: "Ninguno (evento independiente)" },
      ...(linkedGone && event?.serviceId ? [{ value: event.serviceId, label: `${event.serviceName ?? "Servicio"} (ya no disponible)` }] : []),
      ...refs.services.map((s) => ({ value: s.id, label: s.name })),
    ],
    [refs.services, linkedGone, event?.serviceId, event?.serviceName]
  );
  const linked: EventServiceRef | null = refs.services.find((s) => s.id === d.serviceId) ?? null;
  const hoursError = d.hoursMode === "custom" ? eventHoursIssue(d.hours) : null;

  async function save() {
    if (hoursError) {
      setError(hoursError);
      return;
    }
    setError(null);
    setFieldError(null);
    setBusy(true);
    try {
      const payload = toPayload(d, event?.currency ?? currency);
      const res = event
        ? await apiFetch<{ eventType: EventTypeView }>(`/api/event-types/${event.id}`, { method: "PATCH", json: payload })
        : await apiFetch<{ eventType: EventTypeView }>("/api/event-types", { method: "POST", json: payload });
      onDirtyChange?.(false);
      onSaved(res.eventType);
    } catch (err) {
      setError(describeError(err));
      setFieldError(null);
    } finally {
      setBusy(false);
    }
  }

  return (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Section title="Qué es">
          <Field label="Nombre" htmlFor="ev-name" required>
            <Input
              id="ev-name"
              value={d.name}
              maxLength={EVENT_LIMITS.name.max}
              placeholder="Consulta inicial"
              onChange={(e) => {
                const name = e.target.value;
                setD((p) => ({ ...p, name, slug: p.slugTouched ? p.slug : slugify(name) }));
              }}
            />
          </Field>
          <MediaImageField
            id="ev-cover"
            label="Portada del evento (opcional)"
            value={d.cover}
            onChange={(v) => set("cover", v)}
          />
          <p className="-mt-2 text-xs text-text-3">Se muestra arriba de la página de reserva. Sin portada, la página queda limpia, sin hueco.</p>
          <Field label="Descripción corta" htmlFor="ev-desc" hint="Se muestra a quien abre el enlace.">
            <Textarea id="ev-desc" rows={2} maxLength={EVENT_LIMITS.description} value={d.description} onChange={(e) => set("description", e.target.value)} />
          </Field>
          <Field label="Dirección del enlace" htmlFor="ev-slug" hint="Solo letras, números y guiones. Cambiarla rompe los enlaces ya compartidos.">
            <Input
              id="ev-slug"
              value={d.slug}
              maxLength={EVENT_LIMITS.slug.max}
              onChange={(e) => setD((p) => ({ ...p, slug: slugify(e.target.value.replace(/\s+/g, "-")), slugTouched: true }))}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Color">
            <span className="mr-1 text-sm text-text-2">Color</span>
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={d.color === c}
                aria-label={`Color ${c}`}
                onClick={() => set("color", c)}
                className={cn("h-7 w-7 rounded-full border-2", d.color === c ? "border-foreground" : "border-transparent")}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </Section>

        <Section title="Cómo se atiende">
          <Chips<EventModality>
            label="Modalidad"
            value={d.modality}
            onChange={(v) => set("modality", v)}
            options={(Object.keys(MODALITY_LABEL) as EventModality[]).map((m) => ({ value: m, label: MODALITY_LABEL[m] }))}
          />
          {d.modality === "in_person" && (
            <Field label="Sede, dirección o referencia" htmlFor="ev-loc" hint="Lo ve el cliente al reservar y en su confirmación.">
              <Input id="ev-loc" value={d.locationText} maxLength={EVENT_LIMITS.location} onChange={(e) => set("locationText", e.target.value)} />
              {!event && !!refs.profile?.address && d.locationText === refs.profile.address && (
                <p className="text-xs text-text-3">Tomado de tu Perfil. Puedes cambiarlo aquí sin modificar tu Perfil.</p>
              )}
            </Field>
          )}
          {d.modality === "video_call" && (
            <Field
              label="Enlace de la sala (opcional)"
              htmlFor="ev-url"
              hint="Si lo dejas vacío se usa el conector de reuniones de tu agenda (Meet, Zoom…)."
            >
              <Input id="ev-url" type="url" inputMode="url" placeholder="https://" value={d.meetingUrl} onChange={(e) => set("meetingUrl", e.target.value)} />
            </Field>
          )}
          {d.modality === "call_whatsapp" && (
            <Field
              label={freeTextPhone ? "Teléfono o canal (opcional)" : "Celular (opcional)"}
              htmlFor="ev-phone"
              hint={freeTextPhone ? "Ej.: «Te llamamos al número que dejes» o el número desde el que llamas." : "El número desde el que llamas o atiendes por WhatsApp."}
            >
              {freeTextPhone ? (
                <Input id="ev-phone" value={d.callPhone} maxLength={EVENT_LIMITS.callPhone} onChange={(e) => set("callPhone", e.target.value)} />
              ) : (
                <PeruPhoneInput id="ev-phone" value={d.callPhone} onChange={(v) => set("callPhone", v)} />
              )}
              {!event && !!refs.profile?.phone && d.callPhone === refs.profile.phone && (
                <p className="text-xs text-text-3">Tomado de tu Perfil. Puedes cambiarlo aquí sin modificar tu Perfil.</p>
              )}
            </Field>
          )}
        </Section>

        <Section title="Tiempos">
          <Field label="Duración" htmlFor="ev-dur" required hint="Minutos">
            <div className="space-y-2">
              <Chips<number>
                label="Duración"
                value={DURATION_PRESETS.includes(num(d.durationMinutes) as never) ? num(d.durationMinutes) : -1}
                onChange={(v) => set("durationMinutes", String(v))}
                options={DURATION_PRESETS.map((m) => ({ value: m, label: `${m} min` }))}
              />
              <Input id="ev-dur" inputMode="numeric" className="max-w-32" value={d.durationMinutes} onChange={(e) => set("durationMinutes", e.target.value.replace(/\D/g, ""))} />
            </div>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Respiro antes (min)" htmlFor="ev-bb" hint="Aire respecto a la cita anterior.">
              <Input id="ev-bb" inputMode="numeric" value={d.bufferBeforeMinutes} onChange={(e) => set("bufferBeforeMinutes", e.target.value.replace(/\D/g, ""))} />
            </Field>
            <Field label="Respiro después (min)" htmlFor="ev-ba" hint="Aire respecto a la cita siguiente.">
              <Input id="ev-ba" inputMode="numeric" value={d.bufferAfterMinutes} onChange={(e) => set("bufferAfterMinutes", e.target.value.replace(/\D/g, ""))} />
            </Field>
          </div>
          <Field label="Anticipación mínima" htmlFor="ev-notice" hint="Con cuánta anticipación se puede reservar.">
            <div className="space-y-2">
              <Chips<number>
                label="Anticipación mínima"
                value={NOTICE_PRESETS.some((p) => p.minutes === num(d.minNoticeMinutes)) ? num(d.minNoticeMinutes) : -1}
                onChange={(v) => set("minNoticeMinutes", String(v))}
                options={NOTICE_PRESETS.map((p) => ({ value: p.minutes, label: p.label }))}
              />
              <Input id="ev-notice" inputMode="numeric" className="max-w-32" value={d.minNoticeMinutes} onChange={(e) => set("minNoticeMinutes", e.target.value.replace(/\D/g, ""))} aria-label="Anticipación mínima en minutos" />
            </div>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Se puede reservar hasta (días)" htmlFor="ev-adv" hint={`De 1 a ${EVENT_LIMITS.maxAdvanceDays.max}.`}>
              <Input id="ev-adv" inputMode="numeric" value={d.maxAdvanceDays} onChange={(e) => set("maxAdvanceDays", e.target.value.replace(/\D/g, ""))} />
            </Field>
            <div className="space-y-1.5">
              <label className="flex min-h-9 items-center gap-2 text-sm">
                <input type="checkbox" checked={d.limitDaily} onChange={(e) => set("limitDaily", e.target.checked)} />
                Limitar reservas por día
              </label>
              {d.limitDaily && (
                <Input inputMode="numeric" aria-label="Máximo de reservas por día" className="max-w-32" value={d.dailyBookingLimit} onChange={(e) => set("dailyBookingLimit", e.target.value.replace(/\D/g, ""))} />
              )}
            </div>
          </div>
        </Section>

        <Section title="Quién atiende">
          <Chips<EventAssignment>
            label="Asignación"
            value={d.assignmentMode}
            onChange={(v) => set("assignmentMode", v)}
            options={[
              { value: "auto", label: "Automática (quien esté libre)" },
              { value: "specific", label: "Una persona" },
            ]}
          />
          {d.assignmentMode === "specific" && (
            <Field label="Persona" htmlFor="ev-staff" required>
              <SearchSelect id="ev-staff" value={d.staffId} onChange={(v) => set("staffId", v)} options={staffOptions} placeholder="Elige a quién atiende" emptyLabel="Aún no hay equipo registrado" />
            </Field>
          )}
          {refs.services.length > 0 && (
            <Field label="Servicio del catálogo (opcional)" htmlFor="ev-svc" hint="Si lo eliges, solo lo atiende quien da ese servicio.">
              <SearchSelect id="ev-svc" value={d.serviceId} onChange={(v) => set("serviceId", v)} options={serviceOptions} placeholder="Ninguno" />
            </Field>
          )}
          {linkedGone && d.serviceId === event?.serviceId && (
            <p role="alert" className="text-sm text-danger-text">Este servicio está desactivado o ya no existe: el evento no recibe reservas nuevas hasta que lo reactives, elijas otro o quites el vínculo. Las citas ya reservadas no cambian.</p>
          )}
          {linked && (
            <div className="rounded-lg border bg-muted/40 p-3 text-sm">
              <p className="text-text-2">
                «{linked.name}» dura <b>{linked.durationMinutes ? `${linked.durationMinutes} min` : "lo estándar de tu agenda"}</b>
                {linked.priceCents > 0 && <> y cuesta <b>{money(linked.priceCents, event?.currency ?? currency)}{linked.priceMode === "variable" ? " (referencia)" : ""}</b></>}. Este evento usa lo que escribas aquí: el servicio no lo cambia solo.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {linked.durationMinutes != null && num(d.durationMinutes) !== linked.durationMinutes && (
                  <Button type="button" variant="outline" size="sm" onClick={() => set("durationMinutes", String(linked.durationMinutes))}>
                    Usar su duración ({linked.durationMinutes} min)
                  </Button>
                )}
                {linked.priceCents > 0 && d.pricingMode !== "free" && d.price !== (linked.priceCents / 100).toFixed(2) && (
                  <Button type="button" variant="outline" size="sm" onClick={() => set("price", (linked.priceCents / 100).toFixed(2))}>
                    Usar su precio como monto
                  </Button>
                )}
              </div>
            </div>
          )}
        </Section>

        <Section title="Días y horarios">
          <Chips<"business" | "custom">
            label="Días y horarios del evento"
            value={d.hoursMode}
            onChange={(v) => setD((p) => ({ ...p, hoursMode: v, hours: v === "custom" && Object.keys(p.hours).length === 0 ? STARTER_HOURS : p.hours }))}
            options={[
              { value: "business", label: "Los del negocio" },
              { value: "custom", label: "Propios de este evento" },
            ]}
          />
          {d.hoursMode === "business" ? (
            <p className="text-sm text-text-3">Se reserva en el horario de atención del negocio (Ajustes → Agenda), como hasta ahora.</p>
          ) : (
            <>
              <p className="text-sm text-text-3">Elige los días y franjas en que SE PUEDE RESERVAR este evento. Solo se ofrece lo que además esté dentro del horario del negocio, de los turnos del equipo y sin bloqueos.</p>
              <EventHoursEditor value={d.hours} onChange={(h) => set("hours", h)} />
              {hoursError && <p role="alert" className="text-sm text-danger-text">{hoursError}</p>}
              {event?.hoursNote && !hoursError && <p className="text-sm text-warning-text">{event.hoursNote}</p>}
            </>
          )}
        </Section>

        <Section title="Cobro">
          <Chips<EventPricingMode>
            label="Cobro"
            value={d.pricingMode}
            onChange={(v) => set("pricingMode", v)}
            options={(Object.keys(PRICING_LABEL) as EventPricingMode[]).map((m) => ({ value: m, label: PRICING_LABEL[m] }))}
          />
          {d.pricingMode !== "free" && (
            <Field label={d.pricingMode === "deposit" ? "Monto del anticipo" : "Monto a pagar"} htmlFor="ev-price" required>
              <MoneyInput id="ev-price" value={d.price} currency={event?.currency ?? currency} onChange={(v) => set("price", sanitizeDecimal(v))} />
            </Field>
          )}
          {d.pricingMode === "free" ? (
            <p className="text-xs text-text-3">Gratis: la reserva se confirma al instante.</p>
          ) : (
            <>
              <Field
                label="Cómo pagar"
                htmlFor="ev-pay-how"
                required
                hint="Lo ve el cliente al reservar: tu Yape o Plin, cuenta bancaria, enlace de pago… Sin esto el evento no se puede reservar."
              >
                <Textarea
                  id="ev-pay-how"
                  rows={3}
                  maxLength={EVENT_LIMITS.paymentInstructions}
                  value={d.paymentInstructions}
                  placeholder="Ej.: Yape al 999 888 777 (a nombre de …). Envía tu comprobante por WhatsApp."
                  onChange={(e) => set("paymentInstructions", e.target.value)}
                />
              </Field>
              <Field label="Tiempo para pagar (min)" htmlFor="ev-hold" hint="Mientras tanto el horario queda guardado para esta persona. Si no paga, se libera solo.">
                <div className="space-y-2">
                  <Chips<number>
                    label="Tiempo para pagar"
                    value={HOLD_PRESETS.some((p) => p.minutes === num(d.paymentHoldMinutes)) ? num(d.paymentHoldMinutes) : -1}
                    onChange={(v) => set("paymentHoldMinutes", String(v))}
                    options={HOLD_PRESETS.map((p) => ({ value: p.minutes, label: p.label }))}
                  />
                  <Input id="ev-hold" inputMode="numeric" className="max-w-32" value={d.paymentHoldMinutes} onChange={(e) => set("paymentHoldMinutes", e.target.value.replace(/\D/g, ""))} aria-label="Tiempo para pagar en minutos" />
                </div>
              </Field>
              <p className="text-xs text-text-3">La cita queda «pendiente de pago» y se confirma cuando tú confirmas el cobro en el panel de la cita.</p>
            </>
          )}
        </Section>

        <Section title="Preguntas del formulario">
          <p className="text-xs text-text-3">Además de nombre, WhatsApp, correo y notas. Puedes mostrar o pedir una pregunta solo según una respuesta anterior.</p>
          <EventQuestionsEditor questions={d.questions} onChange={(q) => set("questions", q)} />
        </Section>

        <Section title="Cambios del cliente (reprogramar y cancelar)">
          <p className="text-xs text-text-3">
            Cada reserva trae un enlace propio (también disponible como <code>{"{{enlace_gestion}}"}</code> en tus automatizaciones de confirmación y recordatorio).
          </p>
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <Switch checked={d.allowClientReschedule} onCheckedChange={(v) => set("allowClientReschedule", v)} label="Permitir reprogramar" />
            El cliente puede reprogramar
          </label>
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <Switch checked={d.allowClientCancel} onCheckedChange={(v) => set("allowClientCancel", v)} label="Permitir cancelar" />
            El cliente puede cancelar
          </label>
          {(d.allowClientCancel || d.allowClientReschedule) && (
            <Field label="Hasta cuánto antes de la cita (min)" htmlFor="ev-cutoff" hint="Después de ese plazo se le pedirá hablar con el negocio. 0 = hasta que empiece.">
              <div className="space-y-2">
                <Chips<number>
                  label="Plazo para cambios"
                  value={CUTOFF_PRESETS.some((p) => p.minutes === num(d.selfServiceCutoffMinutes)) ? num(d.selfServiceCutoffMinutes) : -1}
                  onChange={(v) => set("selfServiceCutoffMinutes", String(v))}
                  options={CUTOFF_PRESETS.map((p) => ({ value: p.minutes, label: p.label }))}
                />
                <Input id="ev-cutoff" inputMode="numeric" className="max-w-32" value={d.selfServiceCutoffMinutes} onChange={(e) => set("selfServiceCutoffMinutes", e.target.value.replace(/\D/g, ""))} aria-label="Plazo para cambios en minutos" />
              </div>
            </Field>
          )}
        </Section>

        <label className="flex min-h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={d.status === "active"} onChange={(e) => set("status", e.target.checked ? "active" : "paused")} />
          Recibiendo reservas
        </label>

        <div className="sticky bottom-0 -mx-4 border-t bg-background px-4 pb-3 sm:-mx-5 sm:px-5">
        <ModalFooter error={error ?? fieldError}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || d.name.trim().length < EVENT_LIMITS.name.min || questionIssues(d.questions).length > 0}>
            {busy ? "Guardando…" : event ? "Guardar cambios" : "Crear evento"}
          </Button>
        </ModalFooter>
        </div>
      </form>
  );
}

export function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          window.prompt("Copia este enlace:", url);
        }
      }}
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? "Copiado" : "Copiar enlace"}
    </Button>
  );
}
