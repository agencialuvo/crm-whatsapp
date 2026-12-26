"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CalendarCheck, Minus, Plus, CheckCircle2, ChevronLeft, ChevronRight, Clock, MapPin, Phone, UserRound, Users, Video } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiErrorStatus, apiFetch, describeError } from "@/components/negocio/api";
import { evaluateForm, pruneAnswers, resolveForm, type Answers, type AnswerValue, type EventQuestion } from "@/lib/event-form";
import { money } from "@/lib/salon/format";
import { NAME_INVALID_CHARS, PRICING_LABEL, VISITOR_LIMITS } from "@/lib/event-types";
import { cn } from "@/lib/utils";
import {
  canGoNext,
  canGoPrev,
  dayTitle,
  firstAvailableDay,
  monthGrid,
  monthKeyOf,
  monthRange,
  monthTitle,
  safeCoverUrl,
  shiftMonth,
  weekdayInitials,
} from "@/lib/booking-calendar";
import { addDaysISO } from "@/lib/time/slots";
import { PaymentPending } from "@/components/reservar/payment-pending";
import { nationalDigits, PeruPhoneInput } from "@/components/settings/peru-phone-input";
import { initialsOf, type StaffStatus } from "@/lib/booking-staff";
import { Modal } from "@/components/negocio/modal";
import { EXTRA_MAX_QTY, picksToParam, resolvePicks, type PublicExtra } from "@/lib/service-extras";
import { dayPart, DAY_PARTS, endTimeLabel, stripDays, type DayPart } from "@/lib/booking-strip";
import type { PublicBooking, PublicDay, PublicEvent, PublicStaffAvailability, PublicStaffInfo } from "@/server/agenda/event-types";

type Availability = { event: PublicEvent; organizationName: string; timezone: string; today: string; lastDay: string; days: PublicDay[]; staff?: PublicStaffInfo };
type Slot = PublicDay["slots"][number];
type Meta = { event: PublicEvent; timezone: string; today: string; lastDay: string; staff: PublicStaffInfo };
type Span = { from: string; to: string };

export function PublicBookingClient({
  orgSlug,
  eventSlug,
  organizationName,
  initialEvent,
  layout = "page",
  onDone,
  onStep,
}: {
  orgSlug: string;
  eventSlug: string;
  organizationName: string;
  initialEvent: PublicEvent;
  /** `modal`: el contenido de la ventana emergente de la Página de negocio (franja de días, franjas del día, resumen). */
  layout?: "page" | "modal";
  /** Avisa en qué paso está (la ventana cambia su encabezado a «Revisar y confirmar»). */
  onStep?: (step: "pick" | "details") => void;
  /** Se llama cuando la reserva quedó hecha (la ventana emergente deja de pedir confirmación al cerrarse). */
  onDone?: () => void;
}) {
  const base = `/api/reservar/${encodeURIComponent(orgSlug)}/${encodeURIComponent(eventSlug)}`;
  // Paso B: los horarios se piden POR MES (la ventana del evento puede llegar a un año) y se guardan por día.
  const [meta, setMeta] = useState<Meta | null>(null);
  const [byDate, setByDate] = useState<Record<string, Slot[]>>({});
  const covered = useRef<Span[]>([]);
  // El profesional vigente para las consultas (un ref: los efectos y los cambios de mes lo leen sin re-crearse).
  const staffRef = useRef<string | null>(null);
  // «Extras disponibles» elegidos ({ idDelServicio: cantidad }); un ref para que las consultas de huecos lean lo vigente.
  const [extras, setExtras] = useState<Record<string, number>>({});
  const extrasRef = useRef<Record<string, number>>({});
  const [pickingExtras, setPickingExtras] = useState(false);
  const [month, setMonth] = useState<string | null>(null);
  const [loadingMonth, setLoadingMonth] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [step, setStep] = useState<"pick" | "details">("pick");
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;
  useEffect(() => { onStepRef.current?.(step); }, [step]);
  const [coverFailed, setCoverFailed] = useState(false);
  // La zona del visitante solo se conoce en el navegador (se lee tras montar, para no desajustar el HTML).
  const [visitorTz, setVisitorTz] = useState<string | null>(null);
  useEffect(() => setVisitorTz(Intl.DateTimeFormat().resolvedOptions().timeZone || null), []);
  const [form, setForm] = useState({ name: "", phone: "", email: "", notes: "", website: "" });
  // Profesional elegido (null = «Cualquiera disponible»). Cambiarlo recalcula los huecos de esa persona.
  const [staffId, setStaffId] = useState<string | null>(null);
  const [pickingStaff, setPickingStaff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<PublicBooking | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  // Lo que se teclea en las cajas numéricas (para poder escribir «1.» sin que se «arregle» solo).
  const [rawNumbers, setRawNumbers] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // La definición vigente viene con cada consulta de huecos: si el negocio cambió el formulario, se actualiza.
  const event = meta?.event ?? initialEvent;
  const questions = event.questions;
  const formState = useMemo(() => evaluateForm(questions, answers), [questions, answers]);

  const setNumber = (key: string, text: string) => {
    setRawNumbers((r) => ({ ...r, [key]: text }));
    const n = Number(text.trim().replace(",", "."));
    setAnswer(key, text.trim() !== "" && Number.isFinite(n) ? n : undefined);
  };
  const setAnswer = (key: string, value: AnswerValue | undefined) => {
    // Al ocultarse una pregunta su respuesta se limpia (la misma regla que aplica el servidor).
    setAnswers((prev) => {
      const next = pruneAnswers(questions, { ...prev, [key]: value });
      const visible = evaluateForm(questions, next);
      // Lo tecleado en una caja numérica que se ocultó también se olvida (al reaparecer vuelve vacía).
      setRawNumbers((r) => Object.fromEntries(Object.entries(r).filter(([k]) => visible.get(k)?.visible)));
      return next;
    });
    setFieldErrors((e) => {
      if (!(key in e)) return e;
      const { [key]: _gone, ...rest } = e;
      return rest;
    });
  };

  /** Pide un tramo (o, sin tramo, el que el servidor ofrece por defecto) y lo mezcla con lo que ya se tenía. */
  const fetchSpan = useCallback(
    async (span?: Span, reset = false, staff: string | null = staffRef.current): Promise<Meta> => {
      const qs = new URLSearchParams();
      if (span) {
        qs.set("from", span.from);
        qs.set("to", span.to);
      }
      if (staff) qs.set("staff", staff);
      if (Object.keys(extrasRef.current).length > 0) qs.set("extras", picksToParam(extrasRef.current));
      const res = await apiFetch<Availability>(qs.size ? `${base}?${qs.toString()}` : base);
      const staffInfo: PublicStaffInfo = res.staff ?? { fixed: null, choosable: [] };
      const from = span && span.from > res.today ? span.from : res.today;
      const wanted = span ? span.to : addDaysISO(res.today, 61);
      const to = wanted < res.lastDay ? wanted : res.lastDay;
      setMeta({ event: res.event, timezone: res.timezone, today: res.today, lastDay: res.lastDay, staff: staffInfo });
      setByDate((prev) => {
        // Lo del tramo pedido se reemplaza (un día que se quedó sin horarios desaparece); lo demás se conserva.
        const next: Record<string, Slot[]> = {};
        if (!reset) for (const [d, list] of Object.entries(prev)) if (d < from || d > to) next[d] = list;
        for (const d of res.days) next[d.date] = d.slots;
        return next;
      });
      covered.current = reset ? [{ from, to }] : [...covered.current, { from, to }];
      setLoadError(null);
      return { event: res.event, timezone: res.timezone, today: res.today, lastDay: res.lastDay, staff: staffInfo };
    },
    [base]
  );

  /** Los extras elegidos: la cita dura más, así que se vuelven a pedir los horarios (el día se conserva). */
  async function changeExtras(next: Record<string, number>) {
    setPickingExtras(false);
    if (picksToParam(next) === picksToParam(extrasRef.current)) return;
    extrasRef.current = next;
    setExtras(next);
    setLoadingMonth(true);
    try {
      const range = meta && month ? monthRange(month, meta.today, meta.lastDay) : null;
      await fetchSpan(range ?? undefined, true);
    } catch (err) {
      setLoadError(describeError(err));
    } finally {
      setLoadingMonth(false);
    }
  }

  /** El profesional elegido: se recalculan los días y horas de ESA persona (o de cualquiera). */
  async function changeStaff(next: string | null) {
    setPickingStaff(false);
    if (next === staffId) return;
    staffRef.current = next;
    setStaffId(next);
    setDay(null);
    setSlot(null);
    setStep("pick");
    setLoadingMonth(true);
    try {
      const range = meta && month ? monthRange(month, meta.today, meta.lastDay) : null;
      await fetchSpan(range ?? undefined, true, next);
    } catch (err) {
      setLoadError(describeError(err));
    } finally {
      setLoadingMonth(false);
    }
  }

  // Primera carga: el tramo por defecto; se abre el mes del primer día con horarios (o el de hoy).
  useEffect(() => {
    let alive = true;
    fetchSpan()
      .then((m) => {
        if (!alive) return;
        setMonth((cur) => cur ?? monthKeyOf(m.today));
      })
      .catch((err) => alive && setLoadError(describeError(err)));
    return () => {
      alive = false;
    };
  }, [fetchSpan]);
  // Al terminar la primera carga, si el mes de hoy no tiene nada y otro sí, se abre ese.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !meta || Object.keys(byDate).length === 0) return;
    opened.current = true;
    const first = firstAvailableDay(Object.keys(byDate));
    if (first) setMonth(monthKeyOf(first));
  }, [meta, byDate]);

  const isCovered = (r: Span) => covered.current.some((c) => c.from <= r.from && c.to >= r.to);

  async function goToMonth(key: string) {
    if (!meta) return;
    setMonth(key);
    const range = monthRange(key, meta.today, meta.lastDay);
    if (!range || isCovered(range)) return;
    setLoadingMonth(true);
    try {
      await fetchSpan(range);
    } catch (err) {
      setLoadError(describeError(err));
    } finally {
      setLoadingMonth(false);
    }
  }

  /** Tras un 409/422 los horarios cambiaron: se vuelve a pedir el mes que se está viendo. */
  const reloadAfterChange = async () => {
    setSlot(null);
    setStep("pick");
    try {
      const range = meta && month ? monthRange(month, meta.today, meta.lastDay) : null;
      await fetchSpan(range ?? undefined, true);
    } catch (err) {
      setLoadError(describeError(err));
    }
  };

  const available = useMemo(() => new Set(Object.keys(byDate)), [byDate]);
  const slots = useMemo(() => (day ? (byDate[day] ?? []) : []), [byDate, day]);
  // Si el día elegido se quedó sin horarios (tras recargar), se suelta la selección.
  useEffect(() => {
    if (day && !byDate[day] && meta) setDay(null);
    if (slot && !Object.values(byDate).some((l) => l.some((x) => x.startUtc === slot))) {
      setSlot(null);
      setStep("pick");
    }
  }, [byDate, day, slot, meta]);
  const chosen = slots.find((x) => x.startUtc === slot) ?? null;

  /* ---- Ventana emergente (Página de negocio): franja de 7 días, franjas del día y resumen ---- */
  const modal = layout === "modal";
  // Lo elegido en «Extras disponibles»: suma duración y monto a la reserva.
  const picked = useMemo(() => resolvePicks(event.extras ?? [], extras), [event.extras, extras]);
  const totalMinutes = event.durationMinutes + picked.minutes;
  const baseCents = event.pricing.mode !== "free" ? event.pricing.priceCents : (event.servicePrice?.cents ?? 0);
  const baseVariable = event.pricing.mode === "free" && !!event.servicePrice?.variable;
  const hasPrice = event.pricing.mode !== "free" || !!event.servicePrice;
  const currency = event.pricing.currency;
  /** El precio que ve el visitante: lo que cobra la reserva si cobra; si no, el del servicio del catálogo (con los extras sumados). */
  const priceText = !hasPrice ? null : baseVariable ? "Precio a consultar" : money(baseCents + picked.cents, currency);
  useEffect(() => {
    if (done) onDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);
  const slotRow = useRef<HTMLDivElement>(null);
  const [stripStart, setStripStart] = useState<string | null>(null);
  const [part, setPart] = useState<DayPart | null>(null);
  /** Elige un día; sin tocar nada más, deja preseleccionada la primera hora de su primera franja con horarios. */
  const chooseDay = (d: string, list: Slot[] = byDate[d] ?? []) => {
    const first = DAY_PARTS.find((p) => list.some((x) => dayPart(x.time) === p.id))?.id ?? null;
    setDay(d);
    setPart(first);
    setSlot(list.find((x) => dayPart(x.time) === first)?.startUtc ?? null);
  };
  useEffect(() => {
    if (!modal || !meta || day) return;
    const first = firstAvailableDay(Object.keys(byDate));
    if (!first) return;
    setStripStart(first);
    chooseDay(first, byDate[first]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal, meta, byDate, day]);
  // Tras recalcular los horarios (extras o empleado), si la hora elegida ya no existe se deja la primera de la franja.
  useEffect(() => {
    if (!modal || !day || slot || step !== "pick" || loadingMonth) return;
    const list = byDate[day] ?? [];
    const inPart = list.find((x) => (part ? dayPart(x.time) === part : true)) ?? list[0];
    if (inPart) {
      setSlot(inPart.startUtc);
      setPart(dayPart(inPart.time));
    }
  }, [modal, day, slot, step, loadingMonth, byDate, part]);
  /** Mueve la franja una semana y pide los horarios que falten. */
  async function moveStrip(next: string) {
    if (!meta) return;
    setStripStart(next);
    const from = next < meta.today ? meta.today : next;
    const end = addDaysISO(next, 6);
    const to = end > meta.lastDay ? meta.lastDay : end;
    if (from > to || isCovered({ from, to })) return;
    setLoadingMonth(true);
    try {
      await fetchSpan({ from, to });
    } catch (err) {
      setLoadError(describeError(err));
    } finally {
      setLoadingMonth(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!slot) return;
    setError(null);
    if (!/^\p{L}+\s+\p{L}+/u.test(form.name.trim())) {
      setError("Escribe tu nombre y apellido.");
      return;
    }
    if (nationalDigits(form.phone).length !== 9) {
      setError("Escribe tu celular de 9 dígitos.");
      return;
    }
    // Las mismas reglas que el servidor: se avisa antes de salir, pregunta por pregunta.
    const check = resolveForm(questions, answers);
    const badNumbers: Record<string, string> = {};
    for (const q of questions) {
      const raw = rawNumbers[q.key]?.trim();
      if (q.type === "number" && formState.get(q.key)?.visible && raw && !Number.isFinite(Number(raw.replace(",", ".")))) {
        badNumbers[q.key] = "Escribe un número válido";
      }
    }
    if (!check.ok || Object.keys(badNumbers).length > 0) {
      setFieldErrors({ ...(check.ok ? {} : check.errors), ...badNumbers });
      setError("Revisa las preguntas marcadas.");
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      const res = await apiFetch<{ booking?: PublicBooking }>(base, {
        method: "POST",
        json: {
          startUtc: slot,
          visitor: { name: form.name, phone: form.phone, email: form.email, notes: form.notes, website: form.website },
          answers: check.answers,
          ...(staffId ? { staffId } : {}),
          ...(Object.keys(extras).length > 0 ? { extras } : {}),
        },
      });
      // El señuelo responde ok sin reserva: a una persona nunca le pasa.
      if (res.booking) setDone(res.booking);
    } catch (err) {
      const status = apiErrorStatus(err);
      setError(
        status === 409
          ? "Ese horario acaba de ocuparse. Elige otro, por favor."
          : describeError(err)
      );
      // 422 del formulario: el negocio pudo cambiarlo mientras se llenaba; se vuelve a pedir la definición.
      if (status === 422) void reloadAfterChange();
      // Un 409 significa que los huecos cambiaron: se vuelven a pedir.
      if (status === 409) void reloadAfterChange();
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border bg-card p-6 shadow-sm" role="status">
        <CheckCircle2 className="h-9 w-9 text-success-text" aria-hidden />
        <h1 className="mt-3 text-xl font-bold">{done.confirmed ? "¡Reserva confirmada!" : "Tu horario está guardado"}</h1>
        <p className="mt-1 text-sm text-text-3">{done.eventName} · {organizationName}</p>
        <dl className="mt-4 space-y-2 text-sm">
          <div className="flex gap-2"><CalendarCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd className="font-semibold">{done.label}</dd></div>
          <div className="flex gap-2"><Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd>{done.durationMinutes} min · hora de {done.timezone.replace(/_/g, " ")}</dd></div>
          {done.locationText && <div className="flex gap-2"><MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd>{done.locationText}</dd></div>}
          {done.meetingLink && (
            <div className="flex gap-2"><Video className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd><a className="text-primary underline" href={done.meetingLink} target="_blank" rel="noopener noreferrer">{done.meetingLink}</a></dd></div>
          )}
          {done.linkPending && <p className="text-text-3">Te enviaremos el enlace de la videollamada antes de la cita.</p>}
          {done.callPhone && <div className="flex gap-2"><Phone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd>{done.callPhone}</dd></div>}
        </dl>
        {/* Paso 4: un evento que cobra retiene el horario hasta que se pague. */}
        {!done.confirmed && done.payment && <PaymentPending payment={done.payment} />}
        {done.canSelfManage ? (
          <div className="mt-4 rounded-lg border bg-muted/40 p-3 text-sm">
            <p className="text-text-2">
              {done.confirmed
                ? `Guarda este enlace: con él puedes ver, reprogramar o cancelar tu cita ${done.selfServiceNotice}.`
                : "Guarda este enlace: con él ves el estado de tu pago y, si ya no la quieres, sueltas tu reserva."}
            </p>
            <a href={done.managePath} className={cn(buttonVariants({ variant: "outline" }), "mt-2 w-full")}>{done.confirmed ? "Ver o cambiar mi cita" : "Ver el estado de mi reserva"}</a>
          </div>
        ) : (
          <p className="mt-4 text-sm text-text-3">Guarda esta información. Si necesitas cambiar tu cita, escríbele al negocio por WhatsApp.</p>
        )}
      </div>
    );
  }

  const tzName = (meta?.timezone ?? "").replace(/_/g, " ");
  const detailsNode = (
meta && step === "details" && day && chosen && (
          <form onSubmit={submit} className="space-y-4">
            <button type="button" onClick={() => setStep("pick")} className="inline-flex items-center gap-1 text-sm font-semibold text-primary">
              <ArrowLeft className="h-4 w-4" aria-hidden />{modal ? "Volver" : "Cambiar día u hora"}
            </button>
            <div className="text-center">
              <p className="text-xl font-bold">{dayTitle(day).charAt(0).toUpperCase() + dayTitle(day).slice(1)}</p>
              <p className="mt-0.5 text-lg">{chosen.time} - {endTimeLabel(chosen.time, totalMinutes)} ({totalMinutes} min)</p>
              <p className="mt-1 text-sm text-text-3">{modal ? organizationName : `Hora de ${tzName}`}</p>
            </div>
            <div className="rounded-xl bg-muted/50 p-4 text-sm">
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 break-words font-semibold uppercase">{event.serviceName ?? event.name}</p>
                {priceText && <p className="shrink-0 font-semibold">{priceText}</p>}
              </div>
              {picked.lines.map((l) => (
                <div key={l.extra.id} className="mt-1 flex items-start justify-between gap-3 text-text-2">
                  <p className="min-w-0 break-words">+ {l.extra.name} ×{l.qty}</p>
                  <p className="shrink-0">{l.extra.variable ? l.extra.priceText : money(l.extra.priceCents * l.qty, currency)}</p>
                </div>
              ))}
              <div className="mt-3 border-t pt-3">
                <StaffRow staff={meta.staff} chosenId={staffId} onChange={() => setPickingStaff(true)} />
              </div>
              <div className="mt-3 flex items-baseline justify-end gap-2 border-t pt-3">
                <span className="text-text-3">Total:</span>
                <span className="text-lg font-bold">{priceText ?? "—"}</span>
              </div>
            </div>
            <section aria-labelledby="your-data" className="space-y-3">
              <h2 id="your-data" className="text-base font-bold">Tus datos</h2>
              <label className="block text-sm">Nombre y apellido<span aria-hidden className="text-danger-text"> *</span>
                <Input required minLength={VISITOR_LIMITS.name.min} maxLength={VISITOR_LIMITS.name.max} autoComplete="name" placeholder="Ej. María Pérez" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.replace(NAME_INVALID_CHARS, "") })} />
              </label>
              <div className="space-y-1.5 text-sm">
                <label htmlFor="visitor-phone">Celular (WhatsApp)<span aria-hidden className="text-danger-text"> *</span></label>
                <PeruPhoneInput id="visitor-phone" value={form.phone} onChange={(v) => setForm({ ...form, phone: v })} />
              </div>
              <label className="block text-sm">Dejar una nota (opcional)
                <Textarea rows={2} maxLength={VISITOR_LIMITS.notes} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </label>
              {/* Señuelo anti-bots: invisible para personas. */}
              <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
                <label>Sitio web<input tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} /></label>
              </div>
              <FormQuestions questions={questions} state={formState} answers={answers} errors={fieldErrors} onChange={setAnswer} rawNumbers={rawNumbers} onNumber={setNumber} />
              {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? "Reservando…" : event.pricing.mode === "free" ? "Confirmar reserva" : "Reservar mi horario"}
              </Button>
              <p className="text-center text-xs text-text-3">Tus datos personales serán usados por el negocio solo para gestionar tu cita.</p>
            </section>
          </form>
        ) || null
  );
  const pickerNode = (
    meta && pickingStaff && (
          <StaffPicker
            base={base}
            staff={meta.staff}
            chosenId={staffId}
            day={day ?? firstAvailableDay(Object.keys(byDate))}
            dayChosenByVisitor={!!day}
            slot={slot}
            onPick={(id) => void changeStaff(id)}
            onClose={() => setPickingStaff(false)}
          />
        )
  );
  const cover = coverFailed ? null : safeCoverUrl(event.coverUrl);
  const ModalityIcon = event.modality === "video_call" ? Video : event.modality === "call_whatsapp" ? Phone : MapPin;
  const view = month ?? (meta ? monthKeyOf(meta.today) : null);

  if (modal) {
    const days = meta && stripStart ? stripDays(stripStart, meta.today, meta.lastDay) : [];
    const monthA = days[0] ? monthKeyOf(days[0]) : null;
    const monthB = days.length ? monthKeyOf(days[days.length - 1]!) : null;
    const partSlots = slots.filter((x) => (part ? dayPart(x.time) === part : true));
    return (
      <div className="space-y-4">
        {loadError && <p role="alert" className="text-sm text-danger-text">{loadError}</p>}
        {!meta && !loadError && <p className="py-6 text-center text-sm text-text-3">Buscando horarios…</p>}
        {meta && step === "pick" && stripStart && (
          <>
            <p className="text-center text-xl font-bold" aria-live="polite">
              {monthA ? stripMonth(monthA) : ""}{monthA && monthB && monthA !== monthB ? ` - ${stripMonth(monthB)}` : ""}
            </p>
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Semana anterior" disabled={stripStart <= meta.today} onClick={() => void moveStrip(addDaysISO(stripStart, -7) < meta.today ? meta.today : addDaysISO(stripStart, -7))} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border bg-card shadow-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40">
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </button>
              <div role="group" aria-label="Días" aria-busy={loadingMonth} className={cn("grid min-w-0 flex-1 grid-cols-7 gap-1.5", loadingMonth && "opacity-60")}>
                {days.map((d) => {
                  const open = (byDate[d]?.length ?? 0) > 0;
                  const selected = d === day;
                  return (
                    <button
                      key={d}
                      type="button"
                      disabled={!open}
                      aria-pressed={selected}
                      aria-label={`${dayTitle(d)}${open ? ", con horarios" : ", sin horarios"}`}
                      onClick={() => chooseDay(d)}
                      className={cn(
                        "flex flex-col items-center rounded-lg border px-1 py-2 text-center",
                        selected ? "border-primary bg-primary text-primary-foreground" : open ? "bg-card hover:bg-muted" : "cursor-not-allowed text-text-3/50"
                      )}
                    >
                      <span className="text-xs">{dayInitial(d)}</span>
                      <span className="text-lg font-semibold leading-tight">{Number(d.slice(8, 10))}</span>
                      <span aria-hidden className={cn("mt-1 h-1 w-5 rounded-full", open ? (selected ? "bg-primary-foreground/80" : "bg-success") : "bg-transparent")} />
                    </button>
                  );
                })}
              </div>
              <button type="button" aria-label="Semana siguiente" disabled={addDaysISO(stripStart, 7) > meta.lastDay} onClick={() => void moveStrip(addDaysISO(stripStart, 7))} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border bg-card shadow-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40">
                <ChevronRight className="h-4 w-4" aria-hidden />
              </button>
            </div>
            {!loadingMonth && day === null && <p className="text-center text-sm text-text-3">No hay horarios en estos días. Prueba con la semana siguiente.</p>}

            {day && (
              <>
                <div role="tablist" aria-label="Momento del día" className="mx-auto flex w-fit gap-1 rounded-lg bg-secondary p-1">
                  {DAY_PARTS.map((p) => {
                    const has = slots.some((x) => dayPart(x.time) === p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="tab"
                        aria-selected={part === p.id}
                        disabled={!has}
                        onClick={() => { setPart(p.id); setSlot(slots.find((x) => dayPart(x.time) === p.id)?.startUtc ?? null); }}
                        className={cn("rounded-md px-5 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40", part === p.id ? "bg-card shadow-sm" : "text-text-3 hover:text-foreground")}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2">
                <button type="button" aria-label="Horas anteriores" onClick={() => slotRow.current?.scrollBy({ left: -240, behavior: "smooth" })} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border bg-card shadow-sm hover:bg-muted">
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </button>
                <div ref={slotRow} className="flex min-w-0 flex-1 gap-2 overflow-x-auto scroll-smooth py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="Horas disponibles">
                  {partSlots.map((x) => (
                    <button
                      key={x.startUtc}
                      type="button"
                      aria-pressed={x.startUtc === slot}
                      onClick={() => setSlot(x.startUtc)}
                      className={cn("min-h-10 min-w-[5.5rem] shrink-0 rounded-lg border px-3 text-sm font-medium", x.startUtc === slot ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted")}
                    >
                      {x.time}
                    </button>
                  ))}
                </div>
                <button type="button" aria-label="Horas siguientes" onClick={() => slotRow.current?.scrollBy({ left: 240, behavior: "smooth" })} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border bg-card shadow-sm hover:bg-muted">
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
                </div>
                {chosen && (
                  <div className="space-y-3 rounded-xl bg-muted/50 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <p className="min-w-0 break-words text-base font-semibold">{event.serviceName ?? event.name}</p>
                      <div className="shrink-0 text-right text-sm">
                        {priceText && <p className="text-base font-bold">{priceText}</p>}
                        <p className="text-text-3">{chosen.time} - {endTimeLabel(chosen.time, totalMinutes)}</p>
                      </div>
                    </div>
                    {picked.lines.map((l) => (
                      <div key={l.extra.id} className="flex items-start justify-between gap-3 text-sm">
                        <p className="min-w-0 break-words text-text-2">+ {l.extra.name} ×{l.qty}</p>
                        <p className="shrink-0 text-text-2">{l.extra.variable ? l.extra.priceText : money(l.extra.priceCents * l.qty, currency)}</p>
                      </div>
                    ))}
                    {(event.extras?.length ?? 0) > 0 && (
                      <button type="button" onClick={() => setPickingExtras(true)} className="flex w-full items-center justify-between border-t pt-3 text-left text-sm font-semibold hover:text-primary">
                        <span>Extras disponibles{picked.lines.length > 0 ? ` (${picked.lines.reduce((n, l) => n + l.qty, 0)})` : ""}</span>
                        <ChevronRight className="h-4 w-4 text-text-3" aria-hidden />
                      </button>
                    )}
                    <div className="border-t pt-3">
                      <StaffRow staff={meta.staff} chosenId={staffId} onChange={() => setPickingStaff(true)} />
                    </div>
                  </div>
                )}
                <div className="sticky -bottom-5 z-10 -mx-5 -mb-5 space-y-3 border-t bg-popover px-5 pb-5 pt-3">
                  <div className="flex items-end justify-between gap-3">
                    <p className="text-xs text-text-3">Hora de {tzName}</p>
                    <div className="text-right">
                      <p className="text-sm text-text-3">Total: <span className="ml-1 text-2xl font-bold text-foreground">{priceText ?? "—"}</span></p>
                      <p className="text-sm text-text-3">{totalMinutes} min</p>
                    </div>
                  </div>
                  <Button type="button" className="w-full" disabled={!chosen} onClick={() => setStep("details")}>Continuar</Button>
                </div>
              </>
            )}
          </>
        )}
        {detailsNode}
        {pickerNode}
        {pickingExtras && <ExtrasPicker offered={event.extras ?? []} initial={extras} serviceName={event.serviceName ?? event.name} onApply={(next) => void changeExtras(next)} onClose={() => setPickingExtras(false)} />}
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-sm lg:grid lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      {/* Panel izquierdo: de qué trata el evento. Sin portada no deja hueco. */}
      <aside className="border-b lg:border-b-0 lg:border-r">
        {cover && (
          <div className="aspect-[16/9] w-full overflow-hidden bg-muted">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={cover} alt={`Portada de ${event.name}`} className="h-full w-full object-cover" decoding="async" onError={() => setCoverFailed(true)} />
          </div>
        )}
        <div className="space-y-3 p-5 sm:p-6">
          <p className="text-xs font-semibold uppercase tracking-wide text-text-3">{organizationName}</p>
          <div className="flex items-start gap-2">
            <span className="mt-2 h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: event.color ?? "#64748b" }} aria-hidden />
            <h1 className="text-xl font-bold leading-tight">{event.name}</h1>
          </div>
          <ul className="space-y-1.5 text-sm text-text-2">
            <li className="flex items-center gap-2"><Clock className="h-4 w-4 shrink-0 text-text-3" aria-hidden />{event.durationMinutes} min</li>
            <li className="flex items-start gap-2">
              <ModalityIcon className="mt-0.5 h-4 w-4 shrink-0 text-text-3" aria-hidden />
              <span>{event.modalityLabel}{event.locationText ? ` · ${event.locationText}` : ""}</span>
            </li>
            {event.pricing.mode !== "free" && (
              <li className="rounded-md bg-muted/60 px-2.5 py-1.5 text-text-2">
                <span className="font-semibold">{PRICING_LABEL[event.pricing.mode]}: {money(event.pricing.priceCents, event.pricing.currency)}</span>
                <span className="block text-xs text-text-3">Se paga al reservar; guardamos tu horario mientras tanto.</span>
              </li>
            )}
          </ul>
          {event.serviceName && <p className="text-xs text-text-3">Servicio: <span className="font-semibold text-text-2">{event.serviceName}</span></p>}
          {event.description && <p className="whitespace-pre-line text-sm text-text-2">{event.description}</p>}
        </div>
      </aside>

      {/* Panel derecho: fecha, hora y datos. */}
      <section className="min-w-0 p-5 sm:p-6" aria-label="Reserva">
        {loadError && <p role="alert" className="mb-3 text-sm text-danger-text">{loadError}</p>}
        {!meta && !loadError && <p className="text-sm text-text-3">Buscando horarios…</p>}

        {meta && view && step === "pick" && (
          <div className="space-y-5">
            <StaffRow staff={meta.staff} chosenId={staffId} onChange={() => setPickingStaff(true)} />
            <h2 className="text-base font-bold">Elige un día y una hora</h2>
            <div>
              <div className="mb-2 flex items-center justify-between">
                <button
                  type="button"
                  aria-label="Mes anterior"
                  disabled={!canGoPrev(view, meta.today)}
                  onClick={() => void goToMonth(shiftMonth(view, -1))}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border-strong hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </button>
                <p className="text-sm font-semibold capitalize" aria-live="polite">{monthTitle(view)}</p>
                <button
                  type="button"
                  aria-label="Mes siguiente"
                  disabled={!canGoNext(view, meta.lastDay)}
                  onClick={() => void goToMonth(shiftMonth(view, 1))}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border-strong hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase text-text-3" aria-hidden>
                {weekdayInitials().map((w) => <span key={w}>{w}</span>)}
              </div>
              <div role="group" aria-label={`Calendario de ${monthTitle(view)}`} aria-busy={loadingMonth} className={cn("mt-1 space-y-1", loadingMonth && "opacity-60")}>
                {monthGrid(view, meta.today, meta.lastDay, available).map((week, i) => (
                  <div key={i} className="grid grid-cols-7 gap-1">
                    {week.map((cell, j) => {
                      if (!cell) return <span key={j} aria-hidden />;
                      const selected = cell.date === day;
                      const open = cell.state === "available";
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          disabled={!open}
                          aria-pressed={selected}
                          aria-label={`${dayTitle(cell.date)}${open ? ", con horarios" : ", sin horarios"}`}
                          onClick={() => { setDay(cell.date); setSlot(null); }}
                          className={cn(
                            "relative flex aspect-square min-h-9 items-center justify-center rounded-lg text-sm",
                            selected && "bg-primary font-bold text-primary-foreground",
                            !selected && open && "bg-primary/10 font-semibold text-primary hover:bg-primary/20",
                            !open && "cursor-not-allowed text-text-3/50",
                            cell.date === meta.today && !selected && "ring-1 ring-border-strong"
                          )}
                        >
                          {cell.day}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
              <p className="mt-2 flex items-center gap-3 text-xs text-text-3">
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded bg-primary/20" aria-hidden />Con horarios</span>
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded border" aria-hidden />Sin horarios</span>
              </p>
              {!loadingMonth && !Object.keys(byDate).some((d) => monthKeyOf(d) === view) && (
                <p className="mt-2 text-sm text-text-3">
                  No hay horarios en este mes.
                  {canGoNext(view, meta.lastDay) && (
                    <> <button type="button" className="font-semibold text-primary underline" onClick={() => void goToMonth(shiftMonth(view, 1))}>Ver el mes siguiente</button></>
                  )}
                </p>
              )}
            </div>

            <div aria-live="polite">
              {!day ? (
                <p className="text-sm text-text-3">Elige un día con horarios para ver las horas.</p>
              ) : (
                <>
                  <h3 className="mb-2 text-sm font-bold capitalize">{dayTitle(day)} <span className="font-normal normal-case text-text-3">· hora de {tzName}</span></h3>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-label="Horas disponibles">
                    {slots.map((s) => (
                      <button
                        key={s.startUtc}
                        type="button"
                        aria-pressed={s.startUtc === slot}
                        onClick={() => { setSlot(s.startUtc); setStep("details"); }}
                        className="min-h-10 rounded-lg border border-primary/40 px-3 text-sm font-semibold text-primary hover:bg-primary/10"
                      >
                        {s.time}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {visitorTz && meta.timezone && visitorTz !== meta.timezone && (
                <p className="mt-3 text-xs text-text-3">Tu zona horaria es {visitorTz.replace(/_/g, " ")}. Los horarios se muestran en hora de {tzName}, la del negocio.</p>
              )}
            </div>
          </div>
        )}

        {detailsNode}
        {pickerNode}
      </section>
    </div>
  );
}

/** «diciembre de 2026» → «Diciembre 2026». */
const stripMonth = (key: string): string => {
  const t = monthTitle(key).replace(" de ", " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

const dayInitial = (iso: string): string => ["Dom.", "Lun.", "Mar.", "Mié.", "Jue.", "Vie.", "Sáb."][new Date(`${iso}T12:00:00Z`).getUTCDay()] ?? "";

/** «Extras disponibles»: otros servicios que se suman a la reserva, con su cantidad. Se aplican al pulsar «Continuar con la reserva». */
function ExtrasPicker({ offered, initial, serviceName, onApply, onClose }: { offered: PublicExtra[]; initial: Record<string, number>; serviceName: string; onApply: (picks: Record<string, number>) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<Record<string, number>>(initial);
  const set = (id: string, qty: number) =>
    setDraft((d) => {
      const { [id]: _drop, ...rest } = d;
      return qty > 0 ? { ...rest, [id]: Math.min(EXTRA_MAX_QTY, qty) } : rest;
    });
  return (
    <Modal title="Extras disponibles" description={serviceName} onClose={onClose} size="md">
      <ul className="max-h-[55vh] divide-y overflow-y-auto pr-1">
        {offered.map((x) => {
          const qty = draft[x.id] ?? 0;
          return (
            <li key={x.id} className="flex gap-3 py-4">
              {x.imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={x.imageUrl} alt="" className="h-14 w-14 shrink-0 rounded-md object-cover" loading="lazy" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-3">
                  <p className="break-words font-semibold">{x.name}</p>
                  <div className="shrink-0 text-right">
                    <p className="font-bold">{x.priceText}</p>
                    {x.durationMinutes > 0 && <p className="text-sm text-text-3">+{x.durationMinutes} min</p>}
                  </div>
                </div>
                {x.description && <p className="mt-1 line-clamp-3 text-sm text-text-3">{x.description}</p>}
                <div className="mt-3 flex items-center justify-end gap-3">
                  <button type="button" aria-label={`Quitar ${x.name}`} disabled={qty === 0} onClick={() => set(x.id, qty - 1)} className="inline-flex h-9 w-9 items-center justify-center rounded-md border bg-card hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40">
                    <Minus className="h-4 w-4" aria-hidden />
                  </button>
                  <span className="w-5 text-center font-semibold" aria-live="polite">{qty}</span>
                  <button type="button" aria-label={`Agregar ${x.name}`} disabled={qty >= EXTRA_MAX_QTY} onClick={() => set(x.id, qty + 1)} className="inline-flex h-9 w-9 items-center justify-center rounded-md border bg-card hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40">
                    <Plus className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <Button type="button" className="mt-4 w-full" onClick={() => onApply(draft)}>Continuar con la reserva</Button>
    </Modal>
  );
}

function Avatar({ name, photoUrl, className }: { name: string; photoUrl: string | null; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (photoUrl && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={photoUrl} alt="" onError={() => setFailed(true)} className={cn("shrink-0 rounded-full object-cover", className)} />;
  }
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-bold text-text-2", className)}>
      {name === "" ? <Users className="h-4 w-4" /> : initialsOf(name)}
    </span>
  );
}

/** Quién atiende: la persona fija del evento (sin «Cambiar») o, si se puede elegir, la elegida / «Cualquiera» con «Cambiar». */
function StaffRow({ staff, chosenId, onChange }: { staff: PublicStaffInfo; chosenId: string | null; onChange: () => void }) {
  if (staff.fixed) {
    return (
      <div className="flex items-center gap-3 rounded-lg border p-3 text-sm" aria-label="Profesional">
        <Avatar name={staff.fixed.name} photoUrl={staff.fixed.photoUrl} className="h-9 w-9" />
        <div className="min-w-0">
          <p className="text-xs text-text-3">Profesional</p>
          <p className="truncate font-semibold">{staff.fixed.name}</p>
        </div>
      </div>
    );
  }
  if (staff.choosable.length < 2) return null;
  const chosen = chosenId ? staff.choosable.find((p) => p.id === chosenId) : null;
  return (
    <div className="flex items-center gap-3 rounded-lg border p-3 text-sm">
      {chosen ? <Avatar name={chosen.name} photoUrl={chosen.photoUrl} className="h-9 w-9" /> : <Avatar name="" photoUrl={null} className="h-9 w-9" />}
      <div className="min-w-0 flex-1">
        <p className="text-xs text-text-3">Profesional</p>
        <p className="truncate font-semibold">{chosen ? chosen.name : "Cualquiera disponible"}</p>
        {!chosen && <p className="truncate text-xs text-text-3">Mayor disponibilidad</p>}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onChange}>Cambiar</Button>
    </div>
  );
}

const STATUS_STYLE: Record<StaffStatus, string> = {
  available: "text-success-text",
  later: "text-text-2",
  none: "text-text-3",
};

/** «Seleccionar empleado»: Cualquiera + cada profesional con su disponibilidad real para el día que se está mirando. */
function StaffPicker({
  base,
  staff,
  chosenId,
  day,
  dayChosenByVisitor,
  slot,
  onPick,
  onClose,
}: {
  base: string;
  staff: PublicStaffInfo;
  chosenId: string | null;
  day: string | null;
  dayChosenByVisitor: boolean;
  slot: string | null;
  onPick: (id: string | null) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<PublicStaffAvailability | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!day) return;
    let alive = true;
    const qs = new URLSearchParams({ staffStatus: "1", day });
    if (slot) qs.set("slot", slot);
    apiFetch<PublicStaffAvailability>(`${base}?${qs.toString()}`)
      .then((r) => alive && setData(r))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [base, day, slot]);

  const label = (status: StaffStatus, time: string | null) =>
    status === "available" ? "Disponible" : status === "later" ? `Disponible a las ${time ?? "—"}` : "Sin servicio en la fecha seleccionada";
  const byId = new Map((data?.staff ?? []).map((p) => [p.id, p]));
  const rows = (
    <ul className="space-y-2" role="radiogroup" aria-label="Profesional">
      <li>
        <button
          type="button"
          role="radio"
          aria-checked={chosenId === null}
          onClick={() => onPick(null)}
          className={cn("flex w-full items-center gap-3 rounded-lg border p-3 text-left hover:bg-muted", chosenId === null && "border-primary ring-1 ring-primary")}
        >
          <Avatar name="" photoUrl={null} className="h-10 w-10" />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">Cualquiera disponible</span>
            <span className="block text-xs text-text-3">Mayor disponibilidad</span>
          </span>
        </button>
      </li>
      {staff.choosable.map((p) => {
        const v = byId.get(p.id);
        const status = v?.status ?? null;
        // Con un día elegido por el visitante, quien no atiende ese día no se puede escoger (no habría horas que mostrar).
        const blocked = dayChosenByVisitor && status === "none";
        return (
          <li key={p.id}>
            <button
              type="button"
              role="radio"
              aria-checked={chosenId === p.id}
              disabled={blocked}
              onClick={() => onPick(p.id)}
              className={cn(
                "flex w-full items-center gap-3 rounded-lg border p-3 text-left hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent",
                chosenId === p.id && "border-primary ring-1 ring-primary"
              )}
            >
              <Avatar name={p.name} photoUrl={p.photoUrl} className="h-10 w-10" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{p.name}</span>
                {status && <span className={cn("block text-xs", STATUS_STYLE[status])}>{label(status, v?.time ?? null)}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
  return (
    <Modal title="Seleccionar empleado" description={day ? `Disponibilidad para el ${dayTitle(day)}${slot ? " a la hora elegida" : ""}.` : undefined} onClose={onClose} size="sm">
      <div className="space-y-3">
        {!day && <p className="text-sm text-text-3">Aún no hay días con horarios; puedes elegir a la persona igualmente.</p>}
        {failed && <p role="alert" className="text-sm text-danger-text">No pudimos consultar la disponibilidad. Puedes elegir igualmente.</p>}
        {day && !data && !failed && <p className="text-sm text-text-3" aria-live="polite">Consultando disponibilidad…</p>}
        {rows}
        <p className="flex items-center gap-1.5 text-xs text-text-3"><UserRound className="h-3.5 w-3.5" aria-hidden />Al elegir a alguien, los horarios que ves son los suyos.</p>
      </div>
    </Modal>
  );
}

/** Las preguntas del evento que hoy se ven (según las respuestas), con su error si lo hay. */
function FormQuestions({
  questions,
  state,
  answers,
  errors,
  onChange,
  rawNumbers,
  onNumber,
}: {
  questions: EventQuestion[];
  state: ReturnType<typeof evaluateForm>;
  answers: Answers;
  errors: Record<string, string>;
  onChange: (key: string, value: AnswerValue | undefined) => void;
  rawNumbers: Record<string, string>;
  onNumber: (key: string, text: string) => void;
}) {
  return (
    <>
      {questions.map((q) => {
        const st = state.get(q.key);
        if (!st?.visible) return null;
        const id = `q-${q.key}`;
        const value = answers[q.key];
        const err = errors[q.key];
        const choice = (on: boolean, label: string, key: string, pick: () => void, kind: "radio" | "checkbox") => (
          <label key={key} className="flex min-h-9 items-center gap-2 text-sm">
            <input type={kind} name={id} checked={on} onChange={pick} />
            {label}
          </label>
        );
        return (
          <fieldset key={q.key} className="space-y-1.5" aria-describedby={err ? `${id}-err` : undefined}>
            <legend className="text-sm">
              {q.label}
              {st.required ? <span aria-hidden className="text-danger-text"> *</span> : <span className="text-text-3"> (opcional)</span>}
            </legend>
            {q.help && <p className="text-xs text-text-3">{q.help}</p>}
            {q.type === "text" && (
              <Input id={id} aria-label={q.label} aria-invalid={!!err} maxLength={500} placeholder={q.placeholder ?? undefined} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(q.key, e.target.value)} />
            )}
            {q.type === "textarea" && (
              <Textarea id={id} aria-label={q.label} aria-invalid={!!err} rows={3} maxLength={2000} placeholder={q.placeholder ?? undefined} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(q.key, e.target.value)} />
            )}
            {q.type === "number" && (
              <Input id={id} aria-label={q.label} aria-invalid={!!err} inputMode="decimal" placeholder={q.placeholder ?? undefined} value={rawNumbers[q.key] ?? (typeof value === "number" ? String(value) : "")} onChange={(e) => onNumber(q.key, e.target.value)} />
            )}
            {q.type === "boolean" && (
              <div role="radiogroup" aria-label={q.label} className="flex gap-4">
                {choice(value === true, "Sí", "si", () => onChange(q.key, true), "radio")}
                {choice(value === false, "No", "no", () => onChange(q.key, false), "radio")}
              </div>
            )}
            {q.type === "single_choice" && (
              <div role="radiogroup" aria-label={q.label} className="space-y-0.5">
                {(q.options ?? []).map((o) => choice(value === o.value, o.label, o.value, () => onChange(q.key, o.value), "radio"))}
              </div>
            )}
            {q.type === "multi_choice" && (
              <div role="group" aria-label={q.label} className="space-y-0.5">
                {(q.options ?? []).map((o) => {
                  const list = Array.isArray(value) ? value : [];
                  const on = list.includes(o.value);
                  return choice(on, o.label, o.value, () => onChange(q.key, on ? list.filter((x) => x !== o.value) : [...list, o.value]), "checkbox");
                })}
              </div>
            )}
            {err && (
              <p id={`${id}-err`} role="alert" className="text-sm text-danger-text">
                {err}
              </p>
            )}
          </fieldset>
        );
      })}
    </>
  );
}
