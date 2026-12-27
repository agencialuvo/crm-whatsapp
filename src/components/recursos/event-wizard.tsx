"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlignLeft,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  CreditCard,
  Eye,
  Globe,
  Briefcase,
  Hourglass,
  ListChecks,
  MapPin,
  MoreVertical,
  SlidersHorizontal,
  Timer,
  User,
  Users,
  X,
  CalendarClock,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { MediaImageField } from "@/components/medios/media-picker";
import { Field, MoneyInput, sanitizeDecimal } from "@/components/negocio/fields";
import { PeruPhoneInput } from "@/components/settings/peru-phone-input";
import { apiFetch, describeError } from "@/components/negocio/api";
import { EventQuestionsEditor } from "@/components/citas/event-questions-editor";
import { EventHoursEditor, STARTER_HOURS } from "@/components/citas/event-hours-editor";
import {
  COLORS,
  CUTOFF_PRESETS,
  Chips,
  HOLD_PRESETS,
  draftOf,
  num,
  toPayload,
  type Draft,
  type Refs,
} from "@/components/citas/event-types-client";
import {
  DURATION_PRESETS,
  EVENT_LIMITS,
  MODALITY_LABEL,
  NOTICE_PRESETS,
  PRICING_LABEL,
  publicEventPath,
  slugify,
  type EventAssignment,
  type EventModality,
  type EventPricingMode,
  type EventTypeView,
} from "@/lib/event-types";
import { eventHoursIssue, hoursSummary } from "@/lib/event-hours";
import { questionIssues } from "@/lib/event-form";
import { cn } from "@/lib/utils";

const DEFAULT_NAME = "Nueva reunión";

/** Lo que el negocio escribe en «Descripción» pero sin pasarse del tope del servidor. */
const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

/** Un enlace libre: si «nueva-reunion» ya existe, «nueva-reunion-2», «-3»… (solo cuando la persona no lo escribió a mano). */
export function freeSlug(base: string, taken: readonly string[]): string {
  const root = base || "evento";
  if (!taken.includes(root)) return root;
  for (let i = 2; i < 500; i++) {
    const candidate = `${root.slice(0, EVENT_LIMITS.slug.max - String(i).length - 1)}-${i}`;
    if (!taken.includes(candidate)) return candidate;
  }
  return `${root.slice(0, 50)}-${Date.now().toString(36)}`;
}

/** Una fila plegable: icono, título en negrita, resumen o descripción debajo y flecha. */
function Row({
  icon: Icon,
  title,
  summary,
  open,
  onToggle,
  warn,
  children,
}: {
  icon: LucideIcon;
  title: string;
  summary: ReactNode;
  open: boolean;
  onToggle: () => void;
  warn?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="rounded-xl border bg-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-start gap-3 rounded-xl px-4 py-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon className="mt-0.5 h-[18px] w-[18px] shrink-0 text-text-2" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold">{title}</span>
          <span className={cn("mt-0.5 block text-[13px]", warn ? "text-warning-text" : "text-text-3")}>{summary}</span>
        </span>
        <ChevronDown className={cn("mt-0.5 h-4 w-4 shrink-0 text-text-3 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && <div className="space-y-3 border-t px-4 pb-4 pt-3">{children}</div>}
    </div>
  );
}

/** Un menú pequeño que se cierra con un clic fuera o con Escape (mismo patrón que «Crear recurso»). */
function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/**
 * Crear un evento «Uno a uno» al estilo Calendly: una vista base (Servicio, Ubicación, Disponibilidad, Presentador) con
 * «Crear», y «Más opciones» con el resto de la configuración. Usa el MISMO borrador y la MISMA API que el editor de
 * siempre (`POST /api/event-types`), así que el evento sale en el listado de Recursos y se edita igual que los demás.
 */
export function EventWizard({
  refs,
  currency,
  orgSlug,
  hostName,
  takenSlugs,
  onClose,
  onSaved,
  onDirtyChange,
}: {
  refs: Refs;
  currency: string;
  orgSlug: string;
  hostName: string;
  takenSlugs: readonly string[];
  onClose: () => void;
  onSaved: (saved: EventTypeView) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [d, setD] = useState<Draft>(() => ({ ...draftOf(null, refs.profile), name: DEFAULT_NAME, slug: slugify(DEFAULT_NAME) }));
  const [initial] = useState(() => JSON.stringify(d));
  const [view, setView] = useState<"base" | "more">("base");
  const [open, setOpen] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const colorPop = usePopover();
  const morePop = usePopover();
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));

  const dirty = JSON.stringify(d) !== initial;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const staffOptions = useMemo(() => refs.staff.map((s) => ({ value: s.id, label: s.name })), [refs.staff]);
  const serviceOptions = useMemo(() => refs.services.map((s) => ({ value: s.id, label: s.name })), [refs.services]);
  const hoursError = d.hoursMode === "custom" ? eventHoursIssue(d.hours) : null;
  const staffName = refs.staff.find((s) => s.id === d.staffId)?.name ?? null;
  const duration = num(d.durationMinutes);
  const hasTeam = refs.staff.length > 0;
  const invalid =
    d.name.trim().length < EVENT_LIMITS.name.min ||
    questionIssues(d.questions).length > 0 ||
    !!hoursError ||
    (refs.services.length > 0 && !d.serviceId);
  const toggle = (id: string) => setOpen((o) => (o === id ? null : id));

  /** Elegir un servicio manda: su duración (o la estándar de la agenda si no trae una) pasa a ser la del evento. */
  function pickService(serviceId: string) {
    const svc = refs.services.find((s) => s.id === serviceId);
    setD((p) => ({
      ...p,
      serviceId,
      durationMinutes: svc ? String(svc.durationMinutes ?? refs.slotMinutes ?? 30) : p.durationMinutes,
    }));
  }

  /* ---------------------------------------------------------------- resúmenes de la vista base */
  const durationSummary = Number.isFinite(duration) && duration > 0 ? `${duration} min` : "Indica la duración";
  const hasServices = refs.services.length > 0;
  const linked = refs.services.find((s) => s.id === d.serviceId) ?? null;
  const serviceSummary = hasServices ? (linked ? `${linked.name} · ${durationSummary}` : "Elige un servicio") : durationSummary;
  const locationSummary = (() => {
    if (d.modality === "in_person") return d.locationText.trim() || null;
    if (d.modality === "video_call") return d.meetingUrl.trim() || "Videollamada con el conector de tu agenda (Meet, Zoom…)";
    return d.callPhone.trim() ? `Llamada o WhatsApp · ${d.callPhone.trim()}` : "Llamada o WhatsApp";
  })();
  const availabilitySummary =
    d.hoursMode === "custom"
      ? (hoursSummary(d.hours) ?? "Marca al menos un día")
      : "El horario de atención de tu negocio (Ajustes → Agenda).";
  const hostLabel = d.assignmentMode === "specific" ? (staffName ?? "Elige a la persona") : hasTeam ? "Cualquiera del equipo que esté libre" : hostName;
  const hostIsYou = d.assignmentMode === "auto" && !hasTeam;

  async function save() {
    if (invalid || busy) return;
    setError(null);
    setBusy(true);
    try {
      const payload = toPayload(d, currency);
      // Si la persona no tocó el enlace, se garantiza uno libre; si lo escribió a mano y choca, el servidor avisa.
      if (!d.slugTouched) payload.slug = freeSlug(slugify(d.name), takenSlugs);
      const res = await apiFetch<{ eventType: EventTypeView }>("/api/event-types", { method: "POST", json: payload });
      onDirtyChange?.(false);
      onSaved(res.eventType);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  /* ---------------------------------------------------------------- encabezado (igual en las dos vistas) */
  const header = (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-text-3">Tipo de evento</p>
        <div className="flex items-center gap-1">
          {view === "more" && (
            <div ref={morePop.ref} className="relative">
              <Button type="button" size="sm" variant="ghost" aria-label="Más acciones" aria-haspopup="menu" aria-expanded={morePop.open} onClick={() => morePop.setOpen((v) => !v)}>
                <MoreVertical className="h-4 w-4" aria-hidden />
              </Button>
              {morePop.open && (
                <div role="menu" className="absolute right-0 z-20 mt-1 w-56 rounded-lg border bg-background p-1 shadow-lg">
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-secondary"
                    onClick={() => {
                      morePop.setOpen(false);
                      setView("base");
                      setOpen(null);
                    }}
                  >
                    Volver a lo básico
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-secondary"
                    onClick={() => {
                      morePop.setOpen(false);
                      setPreview(true);
                    }}
                  >
                    Vista previa
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full rounded-md px-3 py-2 text-left text-sm text-danger-text hover:bg-secondary"
                    onClick={() => {
                      morePop.setOpen(false);
                      onClose();
                    }}
                  >
                    Descartar y cerrar
                  </button>
                </div>
              )}
            </div>
          )}
          <Button type="button" size="sm" variant="ghost" aria-label="Cerrar" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </div>
      <div className="flex items-center gap-3">
        <div ref={colorPop.ref} className="relative">
          <button
            type="button"
            aria-label="Color del evento"
            aria-haspopup="menu"
            aria-expanded={colorPop.open}
            onClick={() => colorPop.setOpen((v) => !v)}
            className="h-6 w-6 shrink-0 rounded-full border-2 border-background ring-1 ring-border-strong"
            style={{ backgroundColor: d.color ?? COLORS[0] }}
          />
          {colorPop.open && (
            <div role="menu" aria-label="Elige un color" className="absolute left-0 z-20 mt-2 flex gap-2 rounded-lg border bg-background p-2 shadow-lg">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="menuitemradio"
                  aria-checked={d.color === c}
                  aria-label={`Color ${c}`}
                  onClick={() => {
                    set("color", c);
                    colorPop.setOpen(false);
                  }}
                  className={cn("h-6 w-6 rounded-full border-2", d.color === c ? "border-foreground" : "border-transparent")}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          )}
        </div>
        <Input
          aria-label="Título del evento"
          value={d.name}
          maxLength={EVENT_LIMITS.name.max}
          placeholder={DEFAULT_NAME}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const name = e.target.value;
            setD((p) => ({ ...p, name, slug: p.slugTouched ? p.slug : slugify(name) }));
          }}
          className="h-10 border-transparent px-2 text-lg font-bold shadow-none hover:border-border-strong focus-visible:border-input"
        />
      </div>
      <p className="pl-9 text-sm text-text-3">Uno a uno</p>
    </div>
  );

  /* ---------------------------------------------------------------- vista base */
  const baseView = (
    <>
      <div className="space-y-2.5">
        <Row
          icon={hasServices ? Briefcase : Hourglass}
          title="Servicio"
          summary={serviceSummary}
          warn={hasServices && !linked}
          open={open === "dur"}
          onToggle={() => toggle("dur")}
        >
          {hasServices ? (
            <>
              <Field label="Servicio del catálogo" htmlFor="wz-svc" required hint="El evento dura lo que dura el servicio y solo lo atiende quien lo da.">
                <SearchSelect id="wz-svc" value={d.serviceId} onChange={pickService} options={serviceOptions} placeholder="Elige un servicio" />
              </Field>
              {linked && (
                <p className="rounded-lg border bg-muted/40 p-3 text-sm text-text-2">
                  «{linked.name}» dura <b>{durationSummary}</b>
                  {linked.durationMinutes == null && " (la estándar de tu agenda)"}. Para cambiarlo, edita el servicio en <Link href="/servicios" className="font-semibold underline underline-offset-2">Servicios</Link>.
                </p>
              )}
              <p className="text-xs text-text-3">Servicio libre (próximamente).</p>
            </>
          ) : (
            <>
              <p className="rounded-lg border bg-muted/40 p-3 text-sm text-text-2">
                Aún no tienes servicios. Crea uno en <Link href="/servicios" className="font-semibold underline underline-offset-2">Servicios</Link> para que el evento use su duración; mientras tanto puedes indicarla aquí.
              </p>
              <Chips<number>
                label="Duración"
                value={DURATION_PRESETS.includes(duration as never) ? duration : -1}
                onChange={(v) => set("durationMinutes", String(v))}
                options={DURATION_PRESETS.map((m) => ({ value: m, label: `${m} min` }))}
              />
              <Field label="Otra duración (min)" htmlFor="wz-dur" hint={`De ${EVENT_LIMITS.durationMinutes.min} a ${EVENT_LIMITS.durationMinutes.max}.`}>
                <Input id="wz-dur" inputMode="numeric" className="max-w-32" value={d.durationMinutes} onChange={(e) => set("durationMinutes", e.target.value.replace(/\D/g, ""))} />
              </Field>
            </>
          )}
        </Row>

        <Row
          icon={MapPin}
          title="Ubicación"
          summary={locationSummary ?? "Sin ubicación configurada"}
          warn={!locationSummary}
          open={open === "loc"}
          onToggle={() => toggle("loc")}
        >
          <Chips<EventModality>
            label="Modalidad"
            value={d.modality}
            onChange={(v) => set("modality", v)}
            options={(Object.keys(MODALITY_LABEL) as EventModality[]).map((m) => ({ value: m, label: MODALITY_LABEL[m] }))}
          />
          {d.modality === "in_person" && (
            <Field label="Sede, dirección o referencia" htmlFor="wz-loc" hint="Lo ve el cliente al reservar y en su confirmación.">
              <Input id="wz-loc" value={d.locationText} maxLength={EVENT_LIMITS.location} onChange={(e) => set("locationText", e.target.value)} />
            </Field>
          )}
          {d.modality === "video_call" && (
            <Field label="Enlace de la sala (opcional)" htmlFor="wz-url" hint="Si lo dejas vacío se usa el conector de reuniones de tu agenda (Meet, Zoom…).">
              <Input id="wz-url" type="url" inputMode="url" placeholder="https://" value={d.meetingUrl} onChange={(e) => set("meetingUrl", e.target.value)} />
            </Field>
          )}
          {d.modality === "call_whatsapp" && (
            <Field label="Celular (opcional)" htmlFor="wz-phone" hint="El número desde el que llamas o atiendes por WhatsApp.">
              <PeruPhoneInput id="wz-phone" value={d.callPhone} onChange={(v) => set("callPhone", v)} />
            </Field>
          )}
        </Row>

        <Row icon={CalendarClock} title="Disponibilidad" summary={availabilitySummary} warn={!!hoursError} open={open === "av"} onToggle={() => toggle("av")}>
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
            <p className="text-sm text-text-3">Se reserva en el horario de atención del negocio (Ajustes → Agenda).</p>
          ) : (
            <>
              <p className="text-sm text-text-3">Solo se ofrece lo que además esté dentro del horario del negocio, de los turnos del equipo y sin bloqueos.</p>
              <EventHoursEditor value={d.hours} onChange={(h) => set("hours", h)} />
              {hoursError && <p role="alert" className="text-sm text-danger-text">{hoursError}</p>}
            </>
          )}
        </Row>

        <Row
          icon={User}
          title="Presentador"
          summary={
            <span className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-secondary text-[10px] font-bold text-text-2" aria-hidden>
                {d.assignmentMode === "auto" && hasTeam ? <Users className="h-3.5 w-3.5" /> : initials(hostLabel)}
              </span>
              <span>
                {hostLabel}
                {hostIsYou && " (tú)"}
              </span>
            </span>
          }
          warn={d.assignmentMode === "specific" && !d.staffId}
          open={open === "host"}
          onToggle={() => toggle("host")}
        >
          <Chips<EventAssignment>
            label="Asignación"
            value={d.assignmentMode}
            onChange={(v) => set("assignmentMode", v)}
            options={[
              { value: "auto", label: hasTeam ? "Automática (quien esté libre)" : "Tú" },
              { value: "specific", label: "Una persona del equipo" },
            ]}
          />
          {d.assignmentMode === "specific" && (
            <Field label="Persona" htmlFor="wz-staff" required>
              <SearchSelect id="wz-staff" value={d.staffId} onChange={(v) => set("staffId", v)} options={staffOptions} placeholder="Elige a quién atiende" emptyLabel="Aún no hay equipo registrado" />
            </Field>
          )}
        </Row>
      </div>

      <div className="sticky bottom-0 z-10 -mx-4 mt-auto border-t bg-background px-4 pb-4 pt-3 sm:-mx-6 sm:px-6">
        {error && (
          <p role="alert" className="mb-3 rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => { setView("more"); setOpen(null); }}>
            Más opciones
          </Button>
          <Button type="button" disabled={busy || invalid} onClick={() => void save()}>
            {busy ? "Creando…" : "Crear"}
          </Button>
        </div>
      </div>
    </>
  );

  /* ---------------------------------------------------------------- vista «Más opciones» */
  const bookingPath = publicEventPath(orgSlug, d.slug || slugify(d.name) || "evento");
  const moreView = (
    <>
      <div className="space-y-2.5">
        <Row icon={AlignLeft} title="Descripción" summary="Cuéntale a tus invitados de qué trata esta reunión" open={open === "desc"} onToggle={() => toggle("desc")}>
          <Field label="Descripción corta" htmlFor="wz-desc" hint="Se muestra a quien abre el enlace.">
            <Textarea id="wz-desc" rows={3} maxLength={EVENT_LIMITS.description} value={d.description} onChange={(e) => set("description", e.target.value)} />
          </Field>
          <MediaImageField id="wz-cover" label="Portada del evento (opcional)" value={d.cover} onChange={(v) => set("cover", v)} />
        </Row>

        <Row icon={Timer} title="Límites y buffers" summary="Tiempos de buffer, límites máximos" open={open === "lim"} onToggle={() => toggle("lim")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Respiro antes (min)" htmlFor="wz-bb" hint="Aire respecto a la cita anterior.">
              <Input id="wz-bb" inputMode="numeric" value={d.bufferBeforeMinutes} onChange={(e) => set("bufferBeforeMinutes", e.target.value.replace(/\D/g, ""))} />
            </Field>
            <Field label="Respiro después (min)" htmlFor="wz-ba" hint="Aire respecto a la cita siguiente.">
              <Input id="wz-ba" inputMode="numeric" value={d.bufferAfterMinutes} onChange={(e) => set("bufferAfterMinutes", e.target.value.replace(/\D/g, ""))} />
            </Field>
          </div>
          <Field label="Anticipación mínima" htmlFor="wz-notice" hint="Con cuánta anticipación se puede reservar.">
            <div className="space-y-2">
              <Chips<number>
                label="Anticipación mínima"
                value={NOTICE_PRESETS.some((p) => p.minutes === num(d.minNoticeMinutes)) ? num(d.minNoticeMinutes) : -1}
                onChange={(v) => set("minNoticeMinutes", String(v))}
                options={NOTICE_PRESETS.map((p) => ({ value: p.minutes, label: p.label }))}
              />
              <Input id="wz-notice" inputMode="numeric" className="max-w-32" aria-label="Anticipación mínima en minutos" value={d.minNoticeMinutes} onChange={(e) => set("minNoticeMinutes", e.target.value.replace(/\D/g, ""))} />
            </div>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Se puede reservar hasta (días)" htmlFor="wz-adv" hint={`De 1 a ${EVENT_LIMITS.maxAdvanceDays.max}.`}>
              <Input id="wz-adv" inputMode="numeric" value={d.maxAdvanceDays} onChange={(e) => set("maxAdvanceDays", e.target.value.replace(/\D/g, ""))} />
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
        </Row>

        <Row
          icon={SlidersHorizontal}
          title="Reglas de ocupado/libre"
          summary="Permite que los invitados reserven sobre reuniones seleccionadas en tu calendario…"
          open={open === "busy"}
          onToggle={() => toggle("busy")}
        >
          <p className="text-sm text-text-2">
            Hoy un horario ocupado nunca se ofrece: cuentan tus citas, los bloqueos de la agenda y, si conectas Google Calendar, lo ocupado de ese calendario.
          </p>
          <p className="text-xs text-text-3">
            Elegir reunión por reunión cuáles se pueden reservar encima aún no está disponible. Lo configuras en{" "}
            <Link href="/ajustes/calendario" className="font-semibold underline underline-offset-2">Ajustes → Calendario</Link>.
          </p>
        </Row>

        <Row
          icon={Globe}
          title="Opciones de página de reserva"
          summary={`/${d.slug || slugify(d.name) || "evento"} · horarios cada 5 min · zona horaria automática`}
          open={open === "page"}
          onToggle={() => toggle("page")}
        >
          <Field label="Dirección del enlace" htmlFor="wz-slug" hint="Solo letras, números y guiones. Cambiarla rompe los enlaces ya compartidos.">
            <Input
              id="wz-slug"
              value={d.slug}
              maxLength={EVENT_LIMITS.slug.max}
              onChange={(e) => setD((p) => ({ ...p, slug: slugify(e.target.value.replace(/\s+/g, "-")), slugTouched: true }))}
            />
          </Field>
          <p className="break-all text-xs text-text-3">Tu enlace: <span className="font-mono">{bookingPath}</span></p>
          <p className="text-xs text-text-3">Los horarios se ofrecen cada 5 minutos y cada invitado los ve en su propia zona horaria.</p>
        </Row>

        <Row icon={ListChecks} title="Formulario del invitado" summary="Solicita nombre, correo, + preguntas" open={open === "form"} onToggle={() => toggle("form")}>
          <p className="text-xs text-text-3">Además de nombre, WhatsApp, correo y notas. Puedes mostrar o pedir una pregunta solo según una respuesta anterior.</p>
          <EventQuestionsEditor questions={d.questions} onChange={(q) => set("questions", q)} />
        </Row>

        <Row icon={CreditCard} title="Pago" summary="Cobrar por tu evento" open={open === "pay"} onToggle={() => toggle("pay")}>
          <Chips<EventPricingMode>
            label="Cobro"
            value={d.pricingMode}
            onChange={(v) => set("pricingMode", v)}
            options={(Object.keys(PRICING_LABEL) as EventPricingMode[]).map((m) => ({ value: m, label: PRICING_LABEL[m] }))}
          />
          {d.pricingMode !== "free" ? (
            <>
              <Field label={d.pricingMode === "deposit" ? "Monto del anticipo" : "Monto a pagar"} htmlFor="wz-price" required>
                <MoneyInput id="wz-price" value={d.price} currency={currency} onChange={(v) => set("price", sanitizeDecimal(v))} />
              </Field>
              <Field label="Cómo pagar" htmlFor="wz-pay-how" required hint="Lo ve el cliente al reservar: tu Yape o Plin, cuenta bancaria, enlace de pago… Sin esto el evento no se puede reservar.">
                <Textarea id="wz-pay-how" rows={3} maxLength={EVENT_LIMITS.paymentInstructions} value={d.paymentInstructions} onChange={(e) => set("paymentInstructions", e.target.value)} />
              </Field>
              <Field label="Tiempo para pagar (min)" htmlFor="wz-hold" hint="Mientras tanto el horario queda guardado para esta persona. Si no paga, se libera solo.">
                <div className="space-y-2">
                  <Chips<number>
                    label="Tiempo para pagar"
                    value={HOLD_PRESETS.some((p) => p.minutes === num(d.paymentHoldMinutes)) ? num(d.paymentHoldMinutes) : -1}
                    onChange={(v) => set("paymentHoldMinutes", String(v))}
                    options={HOLD_PRESETS.map((p) => ({ value: p.minutes, label: p.label }))}
                  />
                  <Input id="wz-hold" inputMode="numeric" className="max-w-32" aria-label="Tiempo para pagar en minutos" value={d.paymentHoldMinutes} onChange={(e) => set("paymentHoldMinutes", e.target.value.replace(/\D/g, ""))} />
                </div>
              </Field>
              <p className="text-xs text-text-3">La cita queda «pendiente de pago» y se confirma cuando tú confirmas el cobro en el panel de la cita.</p>
            </>
          ) : (
            <p className="text-xs text-text-3">Gratis: la reserva se confirma al instante.</p>
          )}
        </Row>

        <Row icon={Bell} title="Notificaciones y automatizaciones" summary="Invitaciones de calendario y avisos" open={open === "notif"} onToggle={() => toggle("notif")}>
          <p className="text-xs text-text-3">
            Cada reserva trae un enlace propio para gestionarla (disponible como <code>{"{{enlace_gestion}}"}</code> en tus automatizaciones).
            Los recordatorios y avisos se crean en <Link href="/automatizaciones" className="font-semibold underline underline-offset-2">Automatizaciones</Link>.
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
            <Field label="Hasta cuánto antes de la cita (min)" htmlFor="wz-cutoff" hint="0 = hasta que empiece.">
              <div className="space-y-2">
                <Chips<number>
                  label="Plazo para cambios"
                  value={CUTOFF_PRESETS.some((p) => p.minutes === num(d.selfServiceCutoffMinutes)) ? num(d.selfServiceCutoffMinutes) : -1}
                  onChange={(v) => set("selfServiceCutoffMinutes", String(v))}
                  options={CUTOFF_PRESETS.map((p) => ({ value: p.minutes, label: p.label }))}
                />
                <Input id="wz-cutoff" inputMode="numeric" className="max-w-32" aria-label="Plazo para cambios en minutos" value={d.selfServiceCutoffMinutes} onChange={(e) => set("selfServiceCutoffMinutes", e.target.value.replace(/\D/g, ""))} />
              </div>
            </Field>
          )}
        </Row>

        <Row icon={CheckCircle2} title="Página de confirmación" summary="Mostrar página de confirmación" open={open === "conf"} onToggle={() => toggle("conf")}>
          <p className="text-sm text-text-2">Al reservar, tu cliente ve una página de confirmación con los datos de su cita, su enlace para gestionarla y, si hay pago, cómo hacerlo.</p>
          <p className="text-xs text-text-3">Esta página se muestra siempre; personalizarla aún no está disponible.</p>
        </Row>

        <label className="flex min-h-9 items-center gap-2 px-1 pt-1 text-sm">
          <input type="checkbox" checked={d.status === "active"} onChange={(e) => set("status", e.target.checked ? "active" : "paused")} />
          Recibiendo reservas
        </label>
      </div>

      <div className="sticky bottom-0 z-10 -mx-4 mt-auto border-t bg-background px-4 pb-4 pt-3 sm:-mx-6 sm:px-6">
        {error && (
          <p role="alert" className="mb-3 rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setPreview(true)}>
            <Eye className="h-4 w-4" aria-hidden /> Vista previa
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => { setView("base"); setOpen(null); }}>
              <ChevronLeft className="h-4 w-4" aria-hidden /> Atrás
            </Button>
            <Button type="button" disabled={busy || invalid} onClick={() => void save()}>
              {busy ? "Guardando…" : "Guardar cambios"}
            </Button>
          </div>
        </div>
      </div>
    </>
  );

  return (
    <div className="flex w-full flex-1 flex-col gap-4">
      {header}
      {view === "base" ? baseView : moreView}

      {preview && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="Vista previa de la reserva">
          <div className="max-h-full w-full max-w-md overflow-y-auto rounded-xl bg-background p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-text-3">Así lo verá tu cliente</p>
              <Button type="button" size="sm" variant="ghost" aria-label="Cerrar vista previa" onClick={() => setPreview(false)}>
                <X className="h-4 w-4" aria-hidden />
              </Button>
            </div>
            {d.cover && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={d.cover.url} alt="" className="mt-3 h-32 w-full rounded-lg object-cover" />
            )}
            <div className="mt-3 flex items-center gap-2">
              <span className="h-3 w-3 rounded-full" style={{ backgroundColor: d.color ?? COLORS[0] }} aria-hidden />
              <h4 className="text-lg font-bold">{d.name.trim() || DEFAULT_NAME}</h4>
            </div>
            <ul className="mt-2 space-y-1 text-sm text-text-2">
              <li>Uno a uno · {serviceSummary}</li>
              <li>{locationSummary ?? "Sin ubicación configurada"}</li>
              <li>{availabilitySummary}</li>
              {d.pricingMode !== "free" && <li>{PRICING_LABEL[d.pricingMode]}</li>}
            </ul>
            {d.description.trim() && <p className="mt-3 whitespace-pre-line text-sm text-text-3">{d.description.trim()}</p>}
            <p className="mt-4 text-xs text-text-3">Vista aproximada: el enlace real aparece cuando creas el evento.</p>
            <div className="mt-4 flex justify-end">
              <Button type="button" variant="outline" onClick={() => setPreview(false)}>
                Cerrar
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
