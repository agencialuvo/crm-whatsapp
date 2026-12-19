import { delayConfigSchema, delayToMs, sendWhatsappConfigSchema } from "@/lib/automation";

/**
 * Automatizaciones — a quién se le puede escribir y por qué alguien queda OMITIDO. Reglas puras (sin base de datos):
 * las prueba la suite y las usan los disparadores, el motor y la pantalla.
 *
 * - Cumpleaños: el saludo es para TODOS los clientes registrados, tengan chat o no (no hay opción que encender). A quien
 *   no tiene chat se le abre con su número, si no está de baja y TODO lo que el flujo envía son plantillas aprobadas
 *   (sin chat no hay ventana de 24 h para texto libre ni adjuntos).
 * - Un disparador que llega tarde (la re-evaluación de anuncios) no arranca un flujo cuyo primer mensaje es texto libre
 *   si la ventana de 24 h ya estará cerrada cuando ese mensaje salga.
 */

/** Por qué un cliente evaluado no recibió el flujo. Se guarda en el historial (`automation_execution_log`, `skipped`). */
export const SKIP_REASONS = {
  opted_out: "El cliente pidió no recibir mensajes automáticos.",
  // `no_chat`, `no_consent` y `enabled_after_send` ya no se producen; se conservan para leer el historial antiguo.
  no_chat:
    "No tenía un chat de WhatsApp y el flujo no escribía a clientes sin chat (regla anterior).",
  no_chat_event: "No tiene un chat de WhatsApp: este disparador solo escribe a quien ya tiene uno.",
  no_phone: "No tiene un número de WhatsApp al que escribir.",
  // Ya no se produce (registrarlo en el sistema = aceptó); se conserva para leer omisiones antiguas del historial.
  no_consent:
    "No tenía registrado que aceptó recibir mensajes de WhatsApp (regla anterior).",
  needs_template:
    "Sin chat solo se puede escribir con plantillas aprobadas, y este flujo envía texto libre, adjuntos o una plantilla sin aprobar.",
  enabled_after_send:
    "La opción para clientes sin chat se activó después de la hora de este envío (regla anterior).",
  window_closed:
    "Pasaron más de 24 h desde su último mensaje y el primer envío del flujo no es una plantilla.",
  missed_day:
    "No se registró el saludo el día que tocaba (la app estuvo detenida o el flujo apagado): no se envía tarde.",
} as const;

export type SkipReason = keyof typeof SKIP_REASONS;

export function skipReasonText(reason: string): string {
  return (SKIP_REASONS as Record<string, string>)[reason] ?? reason;
}

/* ─── El plan de envíos de un flujo ─── */

export type SendKind = "template" | "text" | "media";
export type PlanStep = { id: string; stepType: string; config: unknown };
export type PlanEdge = { sourceStepId: string; targetStepId: string; sourceHandle: string };

export type SendPlan = {
  /** Todo paso de envío alcanzable desde la entrada. */
  sends: { stepId: string; kind: SendKind; templateId: string | null; templateApproved: boolean }[];
  /**
   * El primer envío siguiendo el camino por defecto, y cuánto se espera antes de él. `delayMs` es `null` si no se
   * puede saber (una espera anclada a una cita o a la respuesta, o una espera con ventana horaria).
   */
  first: { stepId: string; kind: SendKind; delayMs: number | null } | null;
  /** El primer envío de CADA rama: lo que abre la conversación. */
  openers?: SendPlan["sends"];
};

function sendKindOf(step: PlanStep): { kind: SendKind; templateId: string | null } | null {
  if (step.stepType === "send_media") return { kind: "media", templateId: null };
  if (step.stepType !== "send_whatsapp") return null;
  const cfg = sendWhatsappConfigSchema.safeParse(step.config);
  const templateId = cfg.success ? (cfg.data.templateId ?? null) : null;
  return templateId ? { kind: "template", templateId } : { kind: "text", templateId: null };
}

export function analyzeSendPlan(
  steps: readonly PlanStep[],
  edges: readonly PlanEdge[],
  entryId: string | null,
  isApproved: (templateId: string) => boolean
): SendPlan {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const out = new Map<string, PlanEdge[]>();
  for (const e of edges) out.set(e.sourceStepId, [...(out.get(e.sourceStepId) ?? []), e]);
  const plan: SendPlan = { sends: [], first: null };
  if (!entryId || !byId.has(entryId)) return plan;

  // Todo lo alcanzable (cualquier rama).
  const seen = new Set<string>();
  const stack = [entryId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const step = byId.get(id);
    if (!step) continue;
    const k = sendKindOf(step);
    if (k) plan.sends.push({ stepId: id, kind: k.kind, templateId: k.templateId, templateApproved: !!k.templateId && isApproved(k.templateId) });
    for (const e of out.get(id) ?? []) stack.push(e.targetStepId);
  }

  // El primer envío de cada rama: se deja de bajar al llegar a un envío.
  const openers: SendPlan["sends"] = [];
  const bySend = new Map(plan.sends.map((s) => [s.stepId, s]));
  const visited = new Set<string>();
  const pending = [entryId];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const send = bySend.get(id);
    if (send) openers.push(send);
    else for (const e of out.get(id) ?? []) pending.push(e.targetStepId);
  }
  plan.openers = openers;

  // El primer envío por el camino por defecto.
  let delay: number | null = 0;
  let cur: string | undefined = entryId;
  const walked = new Set<string>();
  while (cur && !walked.has(cur)) {
    walked.add(cur);
    const step = byId.get(cur);
    if (!step) break;
    const k = sendKindOf(step);
    if (k) {
      plan.first = { stepId: cur, kind: k.kind, delayMs: delay };
      break;
    }
    if (step.stepType === "delay") {
      const cfg = delayConfigSchema.safeParse(step.config);
      if (!cfg.success || cfg.data.window) delay = null;
      else if (delay !== null) delay += delayToMs(cfg.data);
    } else if (step.stepType === "wait_until" || step.stepType === "wait_reply") {
      delay = null;
    }
    const next: PlanEdge[] = out.get(cur) ?? [];
    cur = (next.find((e) => e.sourceHandle === "default") ?? next[0])?.targetStepId;
  }
  return plan;
}

/** Por qué este flujo no puede escribirle a quien está fuera de la ventana de 24 h, o `null` si sí puede. */
export function openingSendProblem(plan: SendPlan): string | null {
  const openers = plan.openers ?? [];
  if (openers.length === 0) return "El flujo no envía ningún mensaje: agrega como primer mensaje una plantilla aprobada por WhatsApp.";
  if (openers.every((s) => s.kind === "template" && s.templateApproved)) return null;
  return "El primer mensaje del flujo debe ser una plantilla aprobada por WhatsApp: a quien lleva tiempo sin escribirte no le llega texto libre ni un adjunto.";
}

/** ¿Se puede abrir el chat con este flujo? Solo si envía algo y TODO lo que envía son plantillas aprobadas. */
export function chatlessReadiness(plan: SendPlan): { ok: true } | { ok: false; reason: SkipReason } {
  if (plan.sends.length === 0) return { ok: false, reason: "needs_template" };
  const allTemplates = plan.sends.every((s) => s.kind === "template" && s.templateApproved);
  return allTemplates ? { ok: true } : { ok: false, reason: "needs_template" };
}

/** Margen para no arrancar un flujo cuyo primer mensaje saldría justo al cerrarse la ventana. */
export const WINDOW_MARGIN_MS = 5 * 60_000;
const WINDOW_24H_MS = 24 * 60 * 60_000;

/**
 * ¿El primer envío del flujo todavía cabe en la ventana de 24 h? Una plantilla siempre cabe. Texto libre o un adjunto
 * necesitan que el último mensaje del cliente sea lo bastante reciente para que la ventana siga abierta cuando salga
 * (ahora + las esperas previas + un margen). Sin entrantes no hay ventana.
 */
export function firstSendFitsWindow(plan: SendPlan, lastInboundAt: Date | null, now: Date): boolean {
  if (!plan.first || plan.first.kind === "template") return true;
  if (!lastInboundAt) return false;
  const sendsAt = now.getTime() + (plan.first.delayMs ?? 0) + WINDOW_MARGIN_MS;
  return lastInboundAt.getTime() + WINDOW_24H_MS > sendsAt;
}

/* ─── Cumpleaños: a quién se le escribe ─── */

export type BirthdayCandidate = {
  id: string;
  /** Tiene un chat de WhatsApp real (no del Laboratorio). */
  hasChat: boolean;
  optedOut: boolean;
  /** Tiene un número al que se le puede abrir el chat. */
  canOpenChat: boolean;
};

export type ReachDecision = { action: "enqueue"; openChat: boolean } | { action: "skip"; reason: SkipReason };

export function decideBirthdayReach(input: {
  candidate: BirthdayCandidate;
  /** ¿El flujo se puede enviar sin chat? (solo plantillas aprobadas). */
  readiness: { ok: true } | { ok: false; reason: SkipReason };
}): ReachDecision {
  const c = input.candidate;
  if (c.optedOut) return { action: "skip", reason: "opted_out" };
  if (c.hasChat) return { action: "enqueue", openChat: false };
  if (!c.canOpenChat) return { action: "skip", reason: "no_phone" };
  if (!input.readiness.ok) return { action: "skip", reason: input.readiness.reason };
  return { action: "enqueue", openChat: true };
}

/** La llave del contexto de la ejecución que permite al motor abrir el chat (solo con plantilla). */
export const OPEN_CHAT_KEY = "openChat";

export function allowsOpenChat(ctx: Record<string, unknown> | null | undefined): boolean {
  return ctx?.[OPEN_CHAT_KEY] === true;
}

/* ─── Variables de una plantilla que quedarían vacías ─── */

export type VariableGap = {
  /** La posición en la plantilla ({{1}}, {{2}}…). */
  position: number;
  /** Lo que el paso pone en esa posición (`{{descuento}}`), o `null` si no pone nada. */
  source: string | null;
};

/**
 * Las posiciones de la plantilla que saldrían VACÍAS con esos valores: Meta rechaza el envío entero si falta una
 * («La plantilla requiere 2 valores: falta {{2}}»). `render` resuelve las variables del flujo (`{{name}}`, `{{descuento}}`…)
 * con los datos de ese tipo de disparador.
 */
export function templateVariableGaps(
  variableCount: number,
  variables: readonly string[] | undefined,
  render: (raw: string) => string
): VariableGap[] {
  const gaps: VariableGap[] = [];
  for (let i = 0; i < variableCount; i++) {
    const raw = variables?.[i]?.trim();
    if (!raw) gaps.push({ position: i + 1, source: null });
    else if (!render(raw).trim()) gaps.push({ position: i + 1, source: raw });
  }
  return gaps;
}

/** El aviso en español de una plantilla con valores vacíos. */
export function describeVariableGaps(templateName: string, gaps: readonly VariableGap[]): string {
  const parts = gaps.map((g) => (g.source ? `{{${g.position}}} («${g.source}» queda vacío)` : `{{${g.position}}} (sin valor)`));
  return `La plantilla «${templateName}» necesita ${parts.join(", ")}.`;
}
