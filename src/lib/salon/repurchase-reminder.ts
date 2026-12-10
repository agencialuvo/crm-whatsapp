import { z } from "zod";
import { MONTH_NAMES } from "@/lib/salon/format";
import { daysBetween } from "@/lib/salon/visits";

/**
 * Ciclo de recompra — Paso 2: reglas PURAS del recordatorio (sin base de datos): a quién se le puede recordar, cuándo
 * no (baja, enfriamiento, mismo episodio, sin chat), los ajustes y lo que el motor recibe en el contexto de la ejecución.
 * El envío NO es un camino aparte: sale por el motor de Automatizaciones (`src/server/business/repurchase-reminders.ts`),
 * que pone la baja, el tope de mensajes, la ventana de 24 h de Meta, las monedas y el sandbox.
 *
 * Marcas: [V] ya existía y se reutiliza · [I] nuevo en el Paso 2, criterio inferido y ajustable.
 *
 * El lenguaje es neutro de rubro («visita o compra»): nada de «cita», «corte» ni «barbero».
 */

/** [I] Días mínimos entre dos recordatorios al mismo cliente (ajustable por negocio). */
export const REMINDER_COOLDOWN_DEFAULT = 14;
export const REMINDER_COOLDOWN_MIN = 3;
export const REMINDER_COOLDOWN_MAX = 90;
/** [I] Tope por pasada automática y por lanzamiento manual en bloque. */
export const REMINDER_AUTO_MAX_PER_RUN = 50;
export const REMINDER_MAX_PER_LAUNCH = 100;

export type ReminderChannel = "engine" | "wa_link";
export type ReminderOrigin = "manual" | "auto";
/** `queued` = encolado en el motor (el envío real queda en su historial) · `opened` = se abrió WhatsApp con el mensaje. */
export type ReminderOutcome = "queued" | "opened";

/* ------------------------------ ajustes ------------------------------ */

export type RepurchaseSettings = {
  /** [I] El barrido recuerda solo, una pasada por día desde `sendHour`. Apagado por defecto. */
  autoEnabled: boolean;
  /** El flujo MANUAL con que sale el recordatorio (manual y automático). Sin flujo, «Recordar» abre WhatsApp y lo registra. */
  flowId: string | null;
  cooldownDays: number;
  /** [I] El automático avisa a «Ya les toca»; con esto también a «Por vencer». El botón manual siempre puede ambos. */
  includeSoon: boolean;
  /** Hora local del negocio desde la que sale el automático. */
  sendHour: number;
};

export const REPURCHASE_SETTINGS_DEFAULTS: RepurchaseSettings = {
  autoEnabled: false,
  flowId: null,
  cooldownDays: REMINDER_COOLDOWN_DEFAULT,
  includeSoon: false,
  sendHour: 10,
};

export const repurchaseSettingsSchema = z
  .object({
    autoEnabled: z.boolean(),
    flowId: z.string().trim().min(1).max(64).nullable(),
    cooldownDays: z.number().int().min(REMINDER_COOLDOWN_MIN).max(REMINDER_COOLDOWN_MAX),
    includeSoon: z.boolean(),
    sendHour: z.number().int().min(0).max(23),
  })
  .strict();

/* ------------------------------ decisión ------------------------------ */

export type ReminderSkip =
  /** Todavía no le toca, o ya se pasó a «perdido» (eso es reconquista, no recordatorio). */
  | "not_due"
  | "lost"
  | "opted_out"
  /** Ya se le recordó hace menos de `cooldownDays`. */
  | "cooldown"
  /** Ya se le recordó por esta misma ausencia (misma última visita): vuelve a ser elegible solo si viene y se vuelve a ausentar. */
  | "same_episode"
  /** Sin chat real de WhatsApp: el motor solo escribe a chats reales. */
  | "no_chat";

export type PreviousReminder = {
  /** Día (AAAA-MM-DD, zona del negocio) en que se registró. */
  day: string;
  /** La última visita del cliente cuando se le recordó: identifica el «episodio» de ausencia. */
  lastVisit: string;
};

export type ReminderDecision = { send: true } | { send: false; reason: ReminderSkip };

/**
 * [I] ¿Se le puede recordar ahora a este cliente? El orden de las razones es el de gravedad: lo que NUNCA se salta
 * (baja) antes que lo que se puede reintentar (enfriamiento).
 *  - `mode: "auto"` solo a «Ya les toca» (o también «Por vencer» con `includeSoon`); el manual, a cualquiera de los dos.
 *  - `viaEngine: false` (respaldo con enlace de WhatsApp) no exige chat: abre WhatsApp con su número.
 */
export function decideReminder(input: {
  status: "soon" | "due" | "lost" | null;
  mode: ReminderOrigin;
  includeSoon: boolean;
  optedOut: boolean;
  reachable: boolean;
  viaEngine: boolean;
  lastVisit: string;
  today: string;
  cooldownDays: number;
  previous: readonly PreviousReminder[];
}): ReminderDecision {
  if (input.status === "lost") return { send: false, reason: "lost" };
  if (input.status === null) return { send: false, reason: "not_due" };
  if (input.mode === "auto" && input.status === "soon" && !input.includeSoon) return { send: false, reason: "not_due" };
  if (input.optedOut) return { send: false, reason: "opted_out" };
  if (input.previous.some((p) => p.lastVisit === input.lastVisit)) return { send: false, reason: "same_episode" };
  if (input.previous.some((p) => daysBetween(p.day, input.today) < input.cooldownDays)) return { send: false, reason: "cooldown" };
  if (input.viaEngine && !input.reachable) return { send: false, reason: "no_chat" };
  return { send: true };
}

export const REMINDER_SKIP_TEXT: Record<ReminderSkip, string> = {
  not_due: "Todavía no le toca",
  lost: "Pasó el doble de su ciclo: es reconquista, no recordatorio",
  opted_out: "Pidió no recibir mensajes",
  cooldown: "Ya se le recordó hace poco",
  same_episode: "Ya se le recordó por esta ausencia",
  no_chat: "No tiene un chat de WhatsApp para escribirle desde el flujo",
};

/* ------------------------------ ejecución del motor ------------------------------ */

/** Llave de la ejecución en el motor: una por ausencia (la última visita la identifica), separada de otros flujos. */
export const repurchaseDedupeKey = (lastVisit: string) => `repurchase:${lastVisit}`;

/** Lo que el recordatorio deja en `automation_run.context.repurchase` (lo lee el motor para las variables del mensaje). */
export type RepurchaseRunContext = {
  status: "soon" | "due";
  /** Días desde su última visita. */
  daysSince: number;
  /** El ciclo con que se le midió, en días. */
  cycleDays: number;
  /** De dónde salió ese ciclo: el suyo, el de su servicio o categoría, o el del negocio. */
  cycleSource: "own" | "group" | "global";
  /** Última visita (AAAA-MM-DD). */
  lastVisit: string;
  /** La misma fecha en palabras («12 de mayo»), para `{{ultima_visita}}`. */
  lastVisitLabel: string;
};

/** «12 de mayo» a partir de AAAA-MM-DD (sin pasar por `Date`: ya es un día del negocio). */
export function dayInWords(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  const name = m ? MONTH_NAMES[Number(m[2]) - 1] : undefined;
  return m && name ? `${Number(m[3])} de ${name.toLowerCase()}` : "";
}

export function buildRepurchaseRunContext(input: {
  status: "soon" | "due";
  daysSince: number;
  cycleDays: number;
  cycleSource: "own" | "group" | "global";
  lastVisit: string;
}): RepurchaseRunContext {
  return { ...input, lastVisitLabel: dayInWords(input.lastVisit) };
}

/** Las variables que entiende un mensaje de recordatorio (para la ayuda del paso y la vista previa). */
export const REPURCHASE_VARIABLES = [
  { key: "{{nombre}}", label: "Nombre del cliente" },
  { key: "{{dias_sin_venir}}", label: "Días desde su última visita" },
  { key: "{{ciclo}}", label: "Cada cuántos días suele volver" },
  { key: "{{ultima_visita}}", label: "Fecha de su última visita («12 de mayo»)" },
] as const;

/** Un mensaje de ejemplo, neutro de rubro, para quien arma el flujo. */
export const REPURCHASE_EXAMPLE_MESSAGE =
  "Hola {{nombre}}, hace {{dias_sin_venir}} días que no te vemos por aquí (tu última visita fue el {{ultima_visita}}). ¿Te ayudamos con tu próxima visita o compra?";

/** El texto del respaldo con enlace de WhatsApp (sin flujo): corto, cordial y neutro de rubro. */
export function reminderLinkText(name: string, daysSince: number): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  const days = daysSince === 1 ? "1 día" : `${daysSince} días`;
  return `¡Hola${first ? ` ${first}` : ""}! Hace ${days} que no te vemos por aquí. ¿Te ayudamos con tu próxima visita o compra?`;
}

/** Enlace de WhatsApp solo con un celular de dígitos (un contacto `bsuid` o sin teléfono no tiene). */
export function reminderLinkUrl(phone: string | null, name: string, daysSince: number): string | null {
  if (!phone || !/^\d{7,15}$/.test(phone)) return null;
  return `https://wa.me/${phone}?text=${encodeURIComponent(reminderLinkText(name, daysSince))}`;
}

/** El aviso de la campanita cuando el recordatorio automático no pudo salir (por el código del error del lanzamiento). */
export function autoNotFiredCopy(code: string): { title: string; message: string } {
  const title = "El recordatorio automático de recompra no salió";
  switch (code) {
    case "flow_inactive":
      return { title, message: "El flujo elegido está apagado. Enciéndelo y el recordatorio saldrá en la siguiente pasada de hoy." };
    case "not_found":
      return { title, message: "El flujo elegido ya no existe. Elige otro en Panel → Ciclo de recompra → Ajustes." };
    case "not_manual_flow":
      return { title, message: "El flujo elegido ya no es de disparador «Manual». Elige otro en Panel → Ciclo de recompra → Ajustes." };
    default:
      return { title, message: "Revisa el flujo elegido (por ejemplo, un valor vacío en su plantilla). Se reintenta en la siguiente pasada." };
  }
}
