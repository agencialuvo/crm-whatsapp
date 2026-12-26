import { describe, expect, it, vi } from "vitest";
import { MAX_CLIENT_RESCHEDULES, readBookingLinkContext, selfServiceDecision, type SelfServiceRules } from "@/lib/booking-manage";
import { renderVars } from "@/lib/automation";
import { systemVariablesFor } from "@/lib/automation-variables";
import { eventTypeCreateSchema, eventTypePatchSchema, isValidSlug } from "@/lib/event-types";
import { emitAutomationEvent } from "@/server/automation/events";
import type { EnqueueInput, FlowRef, TriggerStore } from "@/server/automation/trigger-store";

/**
 * Enlaces de reserva (Paso 3) — las reglas puras de la autogestión (reprogramar y cancelar con plazo), los datos que una cita
 * por enlace le presta a los mensajes y la apertura del chat para confirmar y recordar. Lo que toca la base está en
 * `event-self-service-live.test.ts`.
 */

const START = new Date("2026-11-20T15:00:00Z"); // 10:00 a.m. en Lima
const RULES: SelfServiceRules = { allowCancel: true, allowReschedule: true, cutoffMinutes: 1440 };
const hoursBefore = (h: number) => new Date(START.getTime() - h * 3_600_000);
const decide = (over: Partial<Parameters<typeof selfServiceDecision>[0]> = {}) =>
  selfServiceDecision({ status: "agendada", scheduledAt: START, now: hoursBefore(48), rules: RULES, ...over });

describe("selfServiceDecision", () => {
  it("dentro del plazo se puede cancelar y reprogramar", () => {
    const d = decide();
    expect(d.cancel).toEqual({ ok: true });
    expect(d.reschedule).toEqual({ ok: true });
    expect(d.deadline).toEqual(hoursBefore(24));
  });

  it("justo en el límite todavía se puede; un minuto después ya no", () => {
    expect(decide({ now: hoursBefore(24) }).cancel.ok).toBe(true);
    const late = decide({ now: new Date(hoursBefore(24).getTime() + 60_000) });
    expect(late.cancel).toMatchObject({ ok: false, reason: "too_late" });
    expect(late.reschedule).toMatchObject({ ok: false, reason: "too_late" });
  });

  it("fuera de plazo el mensaje es claro y manda a hablar con el negocio", () => {
    const d = decide({ now: hoursBefore(2) });
    expect(d.cancel.ok).toBe(false);
    if (!d.cancel.ok) expect(d.cancel.message).toMatch(/plazo para cancelar/i);
    if (!d.reschedule.ok) expect(d.reschedule.message).toMatch(/Comunícate con el negocio/);
  });

  it("cada acción se habilita por separado", () => {
    const onlyCancel = decide({ rules: { ...RULES, allowReschedule: false } });
    expect(onlyCancel.cancel.ok).toBe(true);
    expect(onlyCancel.reschedule).toMatchObject({ ok: false, reason: "disabled" });
    const onlyMove = decide({ rules: { ...RULES, allowCancel: false } });
    expect(onlyMove.reschedule.ok).toBe(true);
    expect(onlyMove.cancel).toMatchObject({ ok: false, reason: "disabled" });
  });

  it("con plazo 0 se puede hasta que la cita empiece, y nunca después", () => {
    const rules = { ...RULES, cutoffMinutes: 0 };
    expect(decide({ rules, now: new Date(START.getTime() - 1000) }).cancel.ok).toBe(true);
    expect(decide({ rules, now: START }).cancel).toMatchObject({ ok: false, reason: "past" });
    expect(decide({ rules, now: new Date(START.getTime() + 3_600_000) }).reschedule).toMatchObject({ ok: false, reason: "past" });
  });

  it("una cita cancelada, realizada o no asistida ya no se gestiona", () => {
    for (const status of ["cancelada", "realizada", "no_show"]) {
      const d = decide({ status });
      expect(d.cancel).toMatchObject({ ok: false, reason: "closed" });
      expect(d.reschedule).toMatchObject({ ok: false, reason: "closed" });
    }
  });

  it("el cliente solo puede mover su cita un número limitado de veces; cancelar sigue disponible", () => {
    const d = decide({ clientReschedules: MAX_CLIENT_RESCHEDULES });
    expect(d.reschedule).toMatchObject({ ok: false, reason: "limit" });
    expect(d.cancel.ok).toBe(true);
    expect(decide({ clientReschedules: MAX_CLIENT_RESCHEDULES - 1 }).reschedule.ok).toBe(true);
  });
});

describe("los datos de una cita por enlace en los mensajes", () => {
  const bookingLink = {
    eventName: "Consulta inicial",
    modalityLabel: "Presencial",
    place: "Av. Larco 123",
    meetingLink: "",
    staffName: "Ana",
    manageUrl: "https://app.ejemplo.com/cita/bk_1.firma",
    answers: "Motivo: Control\nEdad: 34",
  };

  it("renderVars resuelve las variables y no deja llaves sueltas", () => {
    const text = renderVars("Hola {{nombre}}: {{evento}} ({{modalidad}}) en {{lugar}} con {{profesional}}.\n{{respuestas}}\nCambios: {{enlace_gestion}}", {
      name: "Lucía",
      bookingLink,
    });
    expect(text).toBe(
      "Hola Lucía: Consulta inicial (Presencial) en Av. Larco 123 con Ana.\nMotivo: Control\nEdad: 34\nCambios: https://app.ejemplo.com/cita/bk_1.firma"
    );
  });

  it("en una cita que no es por enlace salen vacías (nunca «undefined»)", () => {
    expect(renderVars("[{{evento}}][{{enlace_gestion}}]", { name: "Lucía" })).toBe("[][]");
  });

  it("un valor con llaves no se vuelve a interpretar", () => {
    const text = renderVars("{{respuestas}}", { name: "x", bookingLink: { ...bookingLink, answers: "{{nombre}}" } });
    expect(text).toBe("{{nombre}}");
  });

  it("el catálogo las ofrece solo con disparadores de cita", () => {
    const tokens = (t: string) => systemVariablesFor(t).flatMap((g) => g.items.map((i) => i.token));
    for (const trigger of ["booking_created", "booking_reminder", "booking_confirmed"]) {
      expect(tokens(trigger)).toEqual(expect.arrayContaining(["{{enlace_gestion}}", "{{evento}}", "{{lugar}}", "{{enlace_reunion}}", "{{respuestas}}"]));
    }
    expect(tokens("birthday")).not.toContain("{{enlace_gestion}}");
  });

  it("un contexto viejo o mal formado no rompe el envío", () => {
    expect(readBookingLinkContext(undefined)).toBeNull();
    expect(readBookingLinkContext({ bookingLink: "x" })).toBeNull();
    expect(readBookingLinkContext({ bookingLink: { eventName: 5, manageUrl: "u" } })).toMatchObject({ eventName: "", manageUrl: "u" });
  });
});

describe("reglas del tipo de evento (esquema)", () => {
  it("por defecto el cliente puede cancelar y reprogramar hasta 1 día antes", () => {
    const parsed = eventTypeCreateSchema.parse({ name: "Consulta" });
    expect(parsed).toMatchObject({ allowClientCancel: true, allowClientReschedule: true, selfServiceCutoffMinutes: 1440 });
  });

  it("rechaza un plazo fuera de rango o con decimales, sin «arreglarlo»", () => {
    expect(eventTypePatchSchema.safeParse({ selfServiceCutoffMinutes: -1 }).success).toBe(false);
    expect(eventTypePatchSchema.safeParse({ selfServiceCutoffMinutes: 43_201 }).success).toBe(false);
    expect(eventTypePatchSchema.safeParse({ selfServiceCutoffMinutes: 1.5 }).success).toBe(false);
    expect(eventTypePatchSchema.safeParse({ allowClientCancel: "si" }).success).toBe(false);
    expect(eventTypePatchSchema.safeParse({ selfServiceCutoffMinutes: 0, allowClientCancel: false }).success).toBe(true);
  });

  it("«cita» no puede ser el enlace de un evento (es la ruta de gestión)", () => {
    expect(isValidSlug("cita")).toBe(false);
  });
});

describe("confirmación y recordatorios para quien reservó por el enlace (sin chat todavía)", () => {
  const flow = (id: string): FlowRef => ({ id, triggerConfig: null, createdAt: null }) as unknown as FlowRef;
  const SEND_PLAN_OK = { sends: [{ stepId: "s1", kind: "template", templateId: "t1", templateApproved: true }], first: null };
  const SEND_PLAN_TEXT = { sends: [{ stepId: "s1", kind: "text", templateId: null, templateApproved: false }], first: null };

  function store(over: { plan: typeof SEND_PLAN_OK | typeof SEND_PLAN_TEXT; optedOut?: boolean; canOpenChat?: boolean; chat?: boolean }) {
    const enqueued: EnqueueInput[] = [];
    const logSkip = vi.fn(async () => undefined);
    const s = {
      activeFlows: vi.fn(async () => [flow("aut_1")]),
      hasRealConversation: vi.fn(async () => over.chat ?? false),
      sendPlan: vi.fn(async () => over.plan),
      chatCandidate: vi.fn(async () => ({ optedOut: over.optedOut ?? false, canOpenChat: over.canOpenChat ?? true })),
      enqueueFirstStep: vi.fn(async (i: EnqueueInput) => {
        enqueued.push(i);
        return true;
      }),
      logSkip,
    } as unknown as TriggerStore;
    return { s, enqueued, logSkip };
  }
  const event = (allowOpenChat: boolean) => ({
    organizationId: "org_1",
    trigger: "booking_created" as const,
    contactId: "ct_1",
    dedupeKey: "k",
    bookingId: "bk_1",
    context: { bookingLink: { eventName: "X" } },
    allowOpenChat,
  });

  it("con plantillas aprobadas abre el chat: la ejecución lo lleva en el contexto y conserva los datos de la cita", async () => {
    const { s, enqueued } = store({ plan: SEND_PLAN_OK });
    expect(await emitAutomationEvent(event(true), s)).toBe(1);
    expect(enqueued[0]?.context).toMatchObject({ openChat: true, bookingLink: { eventName: "X" } });
  });

  it("con texto libre no arranca (sin ventana de 24 h no hay cómo enviarlo) y deja el motivo", async () => {
    const { s, enqueued, logSkip } = store({ plan: SEND_PLAN_TEXT });
    expect(await emitAutomationEvent(event(true), s)).toBe(0);
    expect(enqueued).toHaveLength(0);
    expect(logSkip).toHaveBeenCalledWith(expect.objectContaining({ reason: "needs_template" }));
  });

  it("quien se dio de baja no recibe nada", async () => {
    const { s, enqueued, logSkip } = store({ plan: SEND_PLAN_OK, optedOut: true });
    expect(await emitAutomationEvent(event(true), s)).toBe(0);
    expect(enqueued).toHaveLength(0);
    expect(logSkip).toHaveBeenCalledWith(expect.objectContaining({ reason: "opted_out" }));
  });

  it("sin permiso del evento (una cita que no es por enlace) sigue omitido como siempre", async () => {
    const { s, enqueued, logSkip } = store({ plan: SEND_PLAN_OK });
    expect(await emitAutomationEvent(event(false), s)).toBe(0);
    expect(enqueued).toHaveLength(0);
    expect(logSkip).toHaveBeenCalledWith(expect.objectContaining({ reason: "no_chat_event" }));
  });

  it("si ya tiene chat no se abre nada nuevo", async () => {
    const { s, enqueued } = store({ plan: SEND_PLAN_TEXT, chat: true });
    expect(await emitAutomationEvent(event(true), s)).toBe(1);
    expect(enqueued[0]?.context).not.toHaveProperty("openChat");
  });
});
