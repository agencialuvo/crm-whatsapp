import {
  BIRTHDAY_DEFAULT_HOUR,
  type BranchAction,
  type ConditionRule,
  type ConditionRuleType,
  type SendWindow,
  type WaitLateAction,
} from "@/lib/automation";
import { summarizeButtons } from "@/lib/whatsapp-buttons-ui";
import { FLOW_TRIGGER_TYPES, type FlowTriggerType } from "@/lib/automation-schemas";
import { EXPIRY_REMINDER_DEFAULT_DAYS } from "@/lib/loyalty-expiry";
import { matchesQuery } from "@/lib/search";
import { nodeTitle, pathLabel, type PickerNode } from "@/lib/ad-picker";
import { adScopeOf, parseAdReferralConfig, type AdReferralConfig } from "@/lib/automation";

/**
 * Automatizaciones — tipos y textos de las pantallas (compartidos y sin React, para probarlos).
 *
 * Los tipos describen lo que devuelve `/api/automations`; las funciones convierten esos datos en las
 * frases que lee la persona («Cada cumpleaños, a las 10:00») y deciden el orden de los pasos con el
 * mismo criterio que el servidor: arriba antes que abajo, izquierda antes que derecha.
 */

export type FlowListItem = {
  id: string;
  name: string;
  triggerType: string;
  active: boolean;
  createdAt: string;
  stepCount: number;
  /** Cómo se edita: lista (`simple`) o lienzo (`canvas`). La lista lo muestra y ofrece abrir en el lienzo. */
  editorMode?: "simple" | "canvas";
  /** 047 — El disparador de anuncio con los nombres VIVOS del catálogo (campaña, conjunto, anuncio); null en los demás. */
  triggerSummary?: string | null;
};

export type FlowDto = {
  id: string;
  name: string;
  triggerType: string;
  triggerConfig: Record<string, unknown> | null;
  active: boolean;
  /** 0117 — El agente espera a que este flujo termine antes de contestar. Los flujos anteriores no lo traen: apagado. */
  holdAgent?: boolean;
  /** Cómo se edita: lista lineal (`simple`) o lienzo (`canvas`). Los flujos anteriores al lienzo no lo traen: `simple`. */
  editorMode?: "simple" | "canvas";
  /** 047 — Ver `FlowListItem.triggerSummary`. */
  triggerSummary?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type StepDto = {
  id: string;
  flowId: string;
  stepType: string;
  config: Record<string, unknown>;
  positionX: number;
  positionY: number;
  order?: number;
};

export type StageOption = { id: string; name: string };
export type TagOption = { id: string; name: string; color: string };
export type TemplateOption = { id: string; name: string; language: string; body: string; status: string };

/* ─── Disparadores ─── */

export const TRIGGER_LABELS: Record<string, string> = {
  birthday: "Cumpleaños",
  stage_changed: "Cambio de etapa",
  lead_created: "Lead nuevo",
  manual: "Manual",
  booking_reminder: "Recordatorio de cita",
  tag_added: "Etiqueta agregada",
  booking_created: "Cita agendada",
  booking_confirmed: "Cita confirmada",
  booking_no_show: "Cliente no asistió",
  booking_completed: "Cita realizada",
  sale_completed: "Venta cobrada",
  ad_referral: "Llegó de un anuncio",
  loyalty_reward_unlocked: "Premio de fidelidad",
  loyalty_stamp_earned: "Sello ganado",
  loyalty_reward_redeemed: "Premio canjeado",
  loyalty_reward_expiring: "Premio por vencer",
};

/**
 * Los disparadores que la pantalla deja crear: todos los que tienen quién los dispare. `manual` ya lo dispara
 * `POST /api/automations/[id]/trigger` (botón «Ejecutar para un contacto»); `booking_reminder` sigue sin disparador
 * y por eso no está en `FLOW_TRIGGER_TYPES`.
 */
export const CREATABLE_TRIGGERS = [...FLOW_TRIGGER_TYPES] satisfies readonly FlowTriggerType[];

export const TRIGGER_HINTS: Record<(typeof CREATABLE_TRIGGERS)[number], string> = {
  birthday: "Saluda a cada cliente el día de su cumpleaños, a la hora que elijas.",
  stage_changed: "Se activa cuando un lead pasa a una etapa del pipeline.",
  lead_created: "Se activa cuando entra un lead nuevo.",
  booking_created:
    "Se activa al agendar una cita (y de nuevo si se reprograma). Ideal para recordatorios: usa «Esperar hasta la cita».",
  booking_confirmed: "Se activa cuando se confirma la asistencia a una cita.",
  booking_no_show: "Se activa cuando una cita se marca como «No asistió».",
  booking_completed:
    "Se activa cuando una cita se cierra como realizada: al marcarla en la Agenda o al cobrarla en Caja. Una vez por cita. Ideal para pedir una reseña o agendar la próxima visita («Esperar» + «Condición»).",
  sale_completed:
    "Se activa con cada venta cobrada en Caja a un cliente identificado, tenga o no tarjeta de fidelidad. Una vez por venta. Usa {{monto}} y {{servicio}} en los mensajes; con «Esperar» (hasta 366 días) sirve para recordatorios a los N días.",
  ad_referral:
    "Se activa cuando un cliente escribe desde un anuncio de Facebook o Instagram. Puedes acotarlo a un anuncio y usar {{servicio}} en los mensajes.",
  manual:
    "Lo inicias tú, para un contacto a la vez, con «Ejecutar para un contacto». Respeta las bajas, el tope de mensajes y la ventana de 24 h.",
  tag_added:
    "Se activa cuando se le asigna una etiqueta a un contacto (a mano o desde su ficha). Lo que haga otra automatización no lo activa.",
  loyalty_reward_unlocked:
    "Se activa cuando un cliente completa los sellos de un premio de su tarjeta de fidelidad. Puedes acotarlo a un premio.",
  loyalty_stamp_earned:
    "Se activa con CADA sello que gana un cliente en Caja, llegue o no a un premio. Puedes acotarlo a un número exacto de sellos o a «N o más», y usar {{sellos}}, {{faltan}} y {{proximo_premio}} en los mensajes.",
  loyalty_reward_redeemed:
    "Se activa cuando un cliente canjea un premio de su tarjeta (en Caja o a mano). Una vez por canje; si la venta del canje se anula, lo que quedaba pendiente se cancela. Puedes acotarlo a un premio y usar {{premio}} y {{descuento}} en los mensajes. Ideal para agradecer o invitar a volver.",
  loyalty_reward_expiring:
    "Avisa unos días antes de que venza un premio con vigencia (la defines por premio en Ajustes → Fidelización). Una vez por premio, nunca el mismo día en que se ganó, y no avisa si ya se canjeó. Usa {{premio}}, {{vence}} y {{dias_para_vencer}} en los mensajes.",
};

export const triggerLabel = (type: string): string => TRIGGER_LABELS[type] ?? type;

/** Nombre con que nace un flujo creado directo en el lienzo, y el disparador con que arranca (apagado, sin pasos). */
export const NEW_FLOW_NAME = "Nuevo flujo";
export const NEW_FLOW_TRIGGER = "manual";

/** Buscador de la lista: por nombre, por el nombre legible del disparador y por su resumen. Sin mayúsculas ni acentos. */
export function flowMatchesQuery(flow: Pick<FlowListItem, "name" | "triggerType" | "triggerSummary">, query: string): boolean {
  return matchesQuery(query, { text: [flow.name, triggerLabel(flow.triggerType), flow.triggerSummary] });
}

/** El nombre que se enviaría al renombrar: recortado; `null` si queda vacío o pasa de 120 (el servidor lo rechazaría). */
export function cleanFlowName(raw: string): string | null {
  const name = raw.trim();
  return name.length >= 1 && name.length <= 120 ? name : null;
}

export const hourLabel = (hour: number): string => `${String(hour).padStart(2, "0")}:00`;

/** `daysOffset` de un flujo de cumpleaños (0, -1, -2…); lo ausente o inválido cuenta como 0. */
export function offsetOf(config: Record<string, unknown> | null): number {
  const v = config?.daysOffset;
  return typeof v === "number" && Number.isInteger(v) && v < 0 ? v : 0;
}

/** «1 día antes», «2 días antes»; `null` si es el mismo día. */
export function offsetShort(offset: number): string | null {
  const n = Math.abs(offset);
  return n === 0 ? null : `${n} ${n === 1 ? "día" : "días"} antes`;
}

/** Opción del desplegable «Momento del envío»: «El mismo día del cumpleaños», «1 día antes del cumpleaños»… */
export function offsetOptionLabel(offset: number): string {
  const short = offsetShort(offset);
  return short ? `${short} del cumpleaños` : "El mismo día del cumpleaños";
}

/** Lo que ofrece la pantalla; un flujo creado por la API con otro valor lo conserva al editarse. */
export const BIRTHDAY_OFFSETS = [0, -1, -2] as const;

/**
 * 047 — La frase del disparador «Llegó de un anuncio» con el nombre VIVO de lo elegido (`resolved` sale del catálogo
 * `meta_ad` en cada lectura). Sin `resolved` (aún no sincronizado, o sin catálogo) se muestra el ID y se dice.
 */
export function describeAdTrigger(cfg: AdReferralConfig, resolved: PickerNode | null): string {
  const { level, id } = adScopeOf(cfg);
  if (level === "any") return "Cuando alguien llega de cualquier anuncio";
  const quoted = resolved ? `«${nodeTitle(resolved)}»` : `${id}`;
  const path = resolved ? pathLabel(resolved) : "";
  const tail = resolved ? (path ? ` (${path})` : "") : " (aún sin sincronizar desde Meta)";
  if (level === "ad") return `Cuando alguien llega del anuncio ${quoted}${tail}`;
  if (level === "adset") return `Cuando alguien llega de cualquier anuncio del conjunto ${quoted}${resolved && path ? ` (campaña ${path})` : tail}`;
  return `Cuando alguien llega de cualquier anuncio de la campaña ${quoted}${tail}`;
}

/** El disparador y sus reglas en una frase. `stages` resuelve el nombre de la etapa; `adNode` el de un anuncio/conjunto/campaña. */
export function describeTrigger(
  type: string,
  config: Record<string, unknown> | null,
  stages: readonly StageOption[] = [],
  adNode: PickerNode | null = null,
  tags: readonly TagOption[] = []
): string {
  switch (type) {
    case "birthday": {
      const hour = typeof config?.hour === "number" ? config.hour : BIRTHDAY_DEFAULT_HOUR;
      const before = offsetShort(offsetOf(config));
      return `Cada cumpleaños${before ? ` (${before})` : ""}, a las ${hourLabel(hour)}`;
    }
    case "stage_changed": {
      const id = config?.toStageId;
      if (typeof id !== "string") return "Cuando un lead cambia de etapa";
      const name = stages.find((s) => s.id === id)?.name;
      return name ? `Cuando un lead pasa a «${name}»` : "Cuando un lead pasa a una etapa que ya no existe";
    }
    case "lead_created":
      return "Cuando entra un lead nuevo";
    case "booking_created":
      return "Cuando se agenda (o se reprograma) una cita";
    case "booking_confirmed":
      return "Cuando se confirma la asistencia a una cita";
    case "booking_no_show":
      return "Cuando una cita se marca como «No asistió»";
    case "booking_completed":
      return "Cuando una cita se cierra como realizada (en la Agenda o al cobrarla)";
    case "sale_completed":
      return "Cada vez que se cobra una venta a un cliente";
    case "ad_referral":
      return describeAdTrigger(parseAdReferralConfig(config), adNode);
    case "manual":
      return "Se inicia a mano";
    case "tag_added": {
      const id = config?.tagId;
      if (typeof id !== "string") return "Cuando se le asigna una etiqueta a un contacto";
      const name = tags.find((t) => t.id === id)?.name;
      return name ? `Cuando se le asigna la etiqueta «${name}»` : "Cuando se le asigna una etiqueta que ya no existe";
    }
    case "loyalty_stamp_earned": {
      const exact = config?.stamps;
      const min = config?.minStamps;
      if (typeof exact === "number" && typeof min === "number") return `Cuando su tarjeta llega a ${exact} sellos (y al menos ${min})`;
      if (typeof exact === "number") return `Cuando su tarjeta llega a ${exact} ${exact === 1 ? "sello" : "sellos"}`;
      if (typeof min === "number") return `Con cada sello, desde que su tarjeta tiene ${min} ${min === 1 ? "sello" : "sellos"}`;
      return "Cada vez que un cliente gana un sello";
    }
    case "loyalty_reward_unlocked": {
      const stamps = config?.stamps;
      return typeof stamps === "number" ? `Cuando un cliente completa el premio de ${stamps} sellos` : "Cuando un cliente desbloquea un premio de fidelidad";
    }
    case "loyalty_reward_redeemed": {
      const stamps = config?.stamps;
      return typeof stamps === "number" ? `Cuando un cliente canjea el premio de ${stamps} sellos` : "Cuando un cliente canjea un premio de fidelidad";
    }
    case "loyalty_reward_expiring": {
      const d = typeof config?.daysBefore === "number" ? config.daysBefore : EXPIRY_REMINDER_DEFAULT_DAYS;
      const stamps = config?.stamps;
      return `${d} ${d === 1 ? "día" : "días"} antes de que venza ${typeof stamps === "number" ? `el premio de ${stamps} sellos` : "un premio de fidelidad"}`;
    }
    default:
      return triggerLabel(type);
  }
}

/* ─── Pasos ─── */

export const STEP_LABELS: Record<string, string> = {
  delay: "Esperar",
  send_whatsapp: "Enviar mensaje de WhatsApp",
  send_media: "Enviar imagen o video",
  condition: "Condición (si / si no)",
  add_tag: "Agregar etiqueta",
  remove_tag: "Quitar etiqueta",
  set_stage: "Mover de etapa",
  wait_until: "Esperar hasta la cita",
  wait_reply: "Esperar respuesta",
  set_var: "Establecer variable",
  switch: "Switch (varias salidas)",
  code_js: "Código JavaScript",
  human_handoff: "Pasar a una persona",
  end_flow: "Terminar flujo",
};

export const stepLabel = (type: string): string => STEP_LABELS[type] ?? type;

/**
 * El ejemplo que se ve en «Nombre (opcional)» de un paso. Neutral: nunca sugiere un tema concreto (cumpleaños, fidelidad) que no
 * tenga que ver con el flujo. Cada tipo de paso muestra algo que tiene sentido para él; el resto, el texto general.
 */
export const GENERIC_STEP_NAME_PLACEHOLDER = "Nombre del paso (opcional)";
const STEP_NAME_PLACEHOLDERS: Record<string, string> = {
  condition: "Ej.: Validar si ya agendó",
  switch: "Ej.: Según el tipo de cliente",
  delay: "Ej.: Esperar un día",
  wait_until: "Ej.: Un día antes de la cita",
  wait_reply: "Ej.: Esperar su confirmación",
  send_whatsapp: "Ej.: Mensaje de seguimiento",
  send_media: "Ej.: Enviar la promoción",
  add_tag: "Ej.: Marcar como interesado",
  remove_tag: "Ej.: Quitar la marca",
  set_stage: "Ej.: Pasar a «Cliente»",
  set_var: "Ej.: Guardar el origen",
  human_handoff: "Ej.: Avisar al equipo",
  end_flow: "Ej.: Ya tiene cita",
};
export const stepNamePlaceholder = (stepType: string): string => STEP_NAME_PLACEHOLDERS[stepType] ?? GENERIC_STEP_NAME_PLACEHOLDER;

/* ─── Duplicar un flujo ─── */

const FLOW_NAME_MAX = 120;
const COPY_SUFFIX = /\s*\(copia(?: (\d+))?\)\s*$/i;
const foldName = (n: string) => n.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();

/**
 * El nombre de la copia de un flujo: «Nombre (copia)», y si ya existe, «Nombre (copia 2)», «Nombre (copia 3)»… Copiar una copia
 * no encadena sufijos: «Nombre (copia)» → «Nombre (copia 2)». Compara sin mayúsculas ni acentos contra los nombres que ya hay y
 * respeta el tope de 120 caracteres recortando el nombre de origen (nunca el sufijo).
 */
export function nextCopyName(original: string, existing: readonly string[]): string {
  const root = original.replace(COPY_SUFFIX, "").trim() || "Flujo";
  const taken = new Set(existing.map(foldName));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " (copia)" : ` (copia ${n})`;
    const name = `${root.length + suffix.length > FLOW_NAME_MAX ? root.slice(0, FLOW_NAME_MAX - suffix.length).trimEnd() : root}${suffix}`;
    if (!taken.has(foldName(name))) return name;
  }
}

export const DELAY_UNIT_LABELS = {
  seconds: { one: "segundo", other: "segundos" },
  minutes: { one: "minuto", other: "minutos" },
  hours: { one: "hora", other: "horas" },
  days: { one: "día", other: "días" },
} as const;

export function describeDelay(amount: number, unit: string): string {
  const label = DELAY_UNIT_LABELS[unit as keyof typeof DELAY_UNIT_LABELS];
  return `Esperar ${amount} ${label ? (amount === 1 ? label.one : label.other) : unit}`;
}

/* ─── Espera anclada a la cita y ventana horaria ─── */

export type OffsetParts = { direction: "before" | "after"; amount: number; unit: "minutes" | "hours" | "days" };

/** Un desplazamiento en minutos como la persona lo escribiría: −1440 → «1 día antes»; 90 → «90 minutos después». */
export function offsetParts(minutes: number): OffsetParts {
  const abs = Math.abs(minutes);
  const direction = minutes < 0 ? "before" : "after";
  if (abs > 0 && abs % 1440 === 0) return { direction, amount: abs / 1440, unit: "days" };
  if (abs > 0 && abs % 60 === 0) return { direction, amount: abs / 60, unit: "hours" };
  return { direction, amount: abs, unit: "minutes" };
}

const UNIT_MINUTES = { minutes: 1, hours: 60, days: 1440 } as const;

/** Lo contrario de `offsetParts`: cantidad, unidad y «antes/después» → minutos con signo. */
export function offsetMinutesOf(direction: "before" | "after", amount: number, unit: keyof typeof UNIT_MINUTES): number {
  const total = amount * UNIT_MINUTES[unit];
  return direction === "before" ? -total : total;
}

/** «El día de la cita», «1 día antes de la cita», «2 horas antes de la cita», «30 minutos después de la cita». */
export function describeBookingOffset(minutes: number): string {
  if (minutes === 0) return "A la hora de la cita";
  const { direction, amount, unit } = offsetParts(minutes);
  const label = DELAY_UNIT_LABELS[unit];
  return `${amount} ${amount === 1 ? label.one : label.other} ${direction === "before" ? "antes" : "después"} de la cita`;
}

/** La ventana horaria en una frase corta, o null si no hay. */
export function describeWindow(window: SendWindow | Record<string, unknown> | null | undefined): string | null {
  if (!window || typeof window !== "object") return null;
  const w = window as Record<string, unknown>;
  if (w.mode === "at" && typeof w.hour === "number") {
    const minute = typeof w.minute === "number" ? w.minute : 0;
    return `a las ${String(w.hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  }
  if (w.mode === "between" && typeof w.fromHour === "number" && typeof w.toHour === "number") {
    return `solo entre las ${hourLabel(w.fromHour)} y las ${hourLabel(w.toHour === 24 ? 0 : w.toHour)}${w.toHour === 24 ? " (medianoche)" : ""}`;
  }
  return null;
}

export const WAIT_LATE_LABELS: Record<WaitLateAction, string> = {
  skip_next: "Omitir el mensaje que sigue y continuar",
  continue: "Continuar de inmediato",
  stop: "Terminar el flujo",
};

/** Texto con tope de largo para un resumen en una línea. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/* ─── Condición ─── */

export const CONDITION_RULE_LABELS: Record<ConditionRuleType, string> = {
  tag_has: "El contacto tiene la etiqueta",
  tag_missing: "El contacto NO tiene la etiqueta",
  booking_confirmed: "La cita está confirmada",
  stage_is: "El lead está en la etapa",
  has_upcoming_booking: "El contacto tiene una cita próxima",
  visited_within_days: "Visitó o compró en los últimos días",
  has_confirmed_upcoming_booking: "Tiene una cita próxima confirmada",
  upcoming_booking_days_lte: "Su próxima cita es dentro de N días o menos",
  inactive_for_days_gte: "Lleva N días o más sin venir",
  visits_gte: "Tiene al menos N visitas",
  stamps_gte: "Su tarjeta de fidelidad tiene al menos X sellos",
  stamps_remaining_lte: "Le faltan pocos sellos para su próximo premio",
  stamps_between: "Sus sellos están entre X y Y",
  loyalty_milestone_is: "El premio que activó el flujo es el del sello X",
  birthday_today: "Hoy es su cumpleaños",
  var_equals: "Una variable del flujo vale…",
  benefit_used: "Ya aprovechó un beneficio este mes o este año",
  var_compare: "Una variable del flujo se compara con un valor o una fecha",
  metric_compare: "Un dato del contacto se compara con un número",
  reward_status: "Estado de sus premios (vigente, vencido…)",
  all_of: "Se cumplen todas estas reglas (Y)",
  any_of: "Se cumple al menos una de estas reglas (O)",
};

/** Cómo se leen los operadores de comparación, en el selector y en el resumen. */
export const OP_LABELS: Record<string, string> = {
  eq: "es igual a",
  neq: "es distinto de",
  gt: "es mayor que",
  gte: "es mayor o igual que",
  lt: "es menor que",
  lte: "es menor o igual que",
};
export const METRIC_LABELS: Record<string, string> = {
  stamps: "Sus sellos",
  visits: "Sus visitas",
  days_since_last_visit: "Los días desde su última visita",
  days_to_next_booking: "Los días hasta su próxima cita",
  stamps_remaining: "Los sellos que le faltan para su próximo premio",
};
export const BENEFIT_LABELS: Record<string, string> = {
  loyalty_reward: "Un premio de su tarjeta",
  birthday: "El descuento de cumpleaños",
};
export const PERIOD_LABELS: Record<string, string> = { month: "Este mes", year: "Este año" };
export const REWARD_STATUS_LABELS: Record<string, string> = {
  none: "No tiene ningún premio alcanzado",
  valid: "Tiene un premio vigente",
  expired: "Sus premios están vencidos",
};

/**
 * Las reglas de «Condición» y «Switch» agrupadas por tema, en el orden en que se ofrecen. Cada regla está en UN solo grupo
 * (una prueba lo exige: una regla nueva no puede quedar fuera del selector).
 */
export const CONDITION_RULE_GROUPS: { label: string; rules: readonly ConditionRuleType[] }[] = [
  {
    label: "Citas",
    rules: [
      "has_upcoming_booking",
      "has_confirmed_upcoming_booking",
      "upcoming_booking_days_lte",
      "visited_within_days",
      "inactive_for_days_gte",
      "visits_gte",
      // La cita del disparo (solo en flujos que empiezan con una cita).
      "booking_confirmed",
    ],
  },
  {
    label: "Fidelización",
    rules: ["stamps_gte", "stamps_between", "stamps_remaining_lte", "loyalty_milestone_is", "reward_status", "benefit_used"],
  },
  { label: "Contacto", rules: ["tag_has", "tag_missing", "stage_is", "birthday_today", "metric_compare"] },
  { label: "Datos del flujo", rules: ["var_equals", "var_compare"] },
  { label: "Combinar reglas", rules: ["all_of", "any_of"] },
];

/** Las reglas que se editan con el formulario compartido nuevo (combinaciones, beneficio usado, comparaciones, premios). */
export const ADVANCED_RULE_TYPES = ["benefit_used", "var_compare", "metric_compare", "reward_status", "all_of", "any_of"] as const;
export const isAdvancedRuleType = (t: string): boolean => (ADVANCED_RULE_TYPES as readonly string[]).includes(t);

/** Los disparadores que se acotan a un premio del programa (`stamps`): desbloqueado, canjeado y por vencer. */
export const isLoyaltyRewardTrigger = (t: string | null | undefined): boolean =>
  t === "loyalty_reward_unlocked" || t === "loyalty_reward_redeemed" || t === "loyalty_reward_expiring";

/** Las combinaciones Y / O: llevan de 2 a 8 reglas simples (nunca otra combinación). */
export const COMPOUND_RULE_TYPES = ["all_of", "any_of"] as const;
export const isCompoundRuleType = (t: string): t is (typeof COMPOUND_RULE_TYPES)[number] => t === "all_of" || t === "any_of";

/**
 * Las opciones del selector de regla, agrupadas. `booking_confirmed` solo se ofrece en un flujo que empieza con una cita
 * (`isBookingFlow`), salvo que sea la regla que ya tiene el bloque (`keep`): una configuración existente se conserva.
 * `leafOnly` quita las combinaciones (las reglas DENTRO de una combinación no se anidan).
 */
export function conditionRuleOptions(
  isBookingFlow: boolean,
  keep?: string,
  opts: { leafOnly?: boolean } = {}
): { value: ConditionRuleType; label: string; group: string }[] {
  return CONDITION_RULE_GROUPS.flatMap((g) =>
    g.rules
      .filter((r) => isBookingFlow || r !== "booking_confirmed" || r === keep)
      .filter((r) => !opts.leafOnly || !isCompoundRuleType(r))
      .map((r) => ({ value: r, label: CONDITION_RULE_LABELS[r], group: g.label }))
  );
}

/** Las ramas de «Esperar respuesta» en el orden del formulario: campo de la configuración → etiqueta. */
export const REPLY_BRANCHES = [
  { key: "onConfirmed", label: "Si confirma", intent: "confirmed" },
  { key: "onDeclined", label: "Si dice que no", intent: "declined" },
  { key: "onReschedule", label: "Si pide reagendar", intent: "reschedule" },
  { key: "onOther", label: "Si responde otra cosa", intent: "other" },
  { key: "onTimeout", label: "Si no responde a tiempo", intent: "timeout" },
] as const;

/** «7 días», «2 horas», «30 minutos» para el tiempo límite de la espera. */
export function describeTimeout(minutes: number): string {
  const { amount, unit } = offsetParts(minutes);
  const label = DELAY_UNIT_LABELS[unit];
  return `${amount} ${amount === 1 ? label.one : label.other}`;
}

export const BRANCH_ACTION_LABELS: Record<BranchAction, string> = {
  continue: "Continuar con el siguiente paso",
  skip_next: "Omitir el siguiente paso y continuar",
  stop: "Terminar el flujo",
};

/** Lo que resuelve nombres de etiquetas y etapas en las tarjetas (por id: el motor nunca compara nombres). */
/** Un archivo de la biblioteca de Medios, lo justo para elegirlo y mostrarlo en un bloque `send_media`. */
export type MediaOption = {
  id: string;
  nombre: string;
  tipo: "image" | "video" | "document";
  ruta: string;
  /** No se puede enviar por WhatsApp (ni con variante ni el original). Un video optimizándose NO lo es. */
  noEnviable?: boolean;
  /** Paso 3b: estado de la variante para WhatsApp, para marcar «(optimizando…)» y avisar si falló. */
  varianteEstado?: "none" | "processing" | "ready" | "failed";
  varianteError?: string | null;
  /** La versión ligera lista (vista previa del paso); null/ausente = se ve el original. */
  urlVariante?: string | null;
};

export type StepRefs = { tags?: readonly TagOption[]; stages?: readonly StageOption[]; media?: readonly MediaOption[] };

/** La regla en una frase: «El contacto tiene la etiqueta «VIP»». */
export function describeRule(rule: ConditionRule | Record<string, unknown> | null | undefined, refs: StepRefs = {}): string {
  const r = (rule ?? {}) as { type?: string; tagId?: string; stageId?: string; days?: number; stamps?: number; visits?: number };
  const dias = (n: number) => `${n} ${n === 1 ? "día" : "días"}`;
  const tag = (id?: string) => {
    const n = refs.tags?.find((t) => t.id === id)?.name;
    return n ? `«${n}»` : "una etiqueta que ya no existe";
  };
  const stage = (id?: string) => {
    const n = refs.stages?.find((st) => st.id === id)?.name;
    return n ? `«${n}»` : "una etapa que ya no existe";
  };
  switch (r.type) {
    case "tag_has":
      return `El contacto tiene la etiqueta ${tag(r.tagId)}`;
    case "tag_missing":
      return `El contacto no tiene la etiqueta ${tag(r.tagId)}`;
    case "booking_confirmed":
      return "La cita está confirmada";
    case "stage_is":
      return `El lead está en la etapa ${stage(r.stageId)}`;
    case "has_upcoming_booking":
      return "El contacto tiene una cita próxima";
    case "visited_within_days":
      return typeof r.days === "number" ? `Visitó o compró en los últimos ${r.days} ${r.days === 1 ? "día" : "días"}` : "Visitó o compró (sin configurar los días)";
    case "has_confirmed_upcoming_booking":
      return "El contacto tiene una cita próxima confirmada";
    case "upcoming_booking_days_lte":
      return typeof r.days === "number"
        ? r.days === 0
          ? "Su próxima cita es hoy"
          : `Su próxima cita es dentro de ${dias(r.days)} o menos`
        : "Días hasta su próxima cita (sin configurar)";
    case "inactive_for_days_gte":
      return typeof r.days === "number" ? `Lleva ${dias(r.days)} o más sin venir` : "Días sin venir (sin configurar)";
    case "visits_gte":
      return typeof r.visits === "number" ? `Tiene al menos ${r.visits} ${r.visits === 1 ? "visita" : "visitas"}` : "Visitas acumuladas (sin configurar)";
    case "stamps_gte":
      return typeof r.stamps === "number" ? `Su tarjeta tiene al menos ${r.stamps} ${r.stamps === 1 ? "sello" : "sellos"}` : "Sellos de la tarjeta (sin configurar)";
    case "stamps_remaining_lte":
      return typeof r.stamps === "number"
        ? `Le ${r.stamps === 1 ? "falta" : "faltan"} como máximo ${r.stamps} ${r.stamps === 1 ? "sello" : "sellos"} para su próximo premio`
        : "Sellos que faltan para su próximo premio (sin configurar)";
    case "stamps_between": {
      const b = r as { min?: number; max?: number };
      return typeof b.min === "number" && typeof b.max === "number"
        ? `Su tarjeta tiene entre ${b.min} y ${b.max} sellos`
        : "Rango de sellos de la tarjeta (sin configurar)";
    }
    case "loyalty_milestone_is":
      return typeof r.stamps === "number" ? `El premio que activó el flujo es el del sello ${r.stamps}` : "Premio del disparo (sin configurar)";
    case "birthday_today":
      return "Hoy es su cumpleaños";
    case "var_equals": {
      const v = r as { key?: string; value?: string };
      return v.key ? `La variable «${v.key}» vale «${v.value ?? ""}»` : "Variable del flujo (sin configurar)";
    }
    case "all_of":
    case "any_of": {
      const list = (rule as { rules?: unknown }).rules;
      if (!Array.isArray(list) || list.length === 0) return "Combinación de reglas (sin configurar)";
      const parts = list.map((x) => describeRule(x as Record<string, unknown>, refs));
      return `${r.type === "all_of" ? "Se cumplen todas" : "Se cumple al menos una"}: ${parts.join(r.type === "all_of" ? " y " : " o ")}`;
    }
    case "benefit_used": {
      const b = r as { benefit?: string; period?: string };
      const what = b.benefit === "birthday" ? "el descuento de cumpleaños" : "un premio de su tarjeta";
      return `Ya aprovechó ${what} ${b.period === "month" ? "este mes" : "este año"}`;
    }
    case "var_compare": {
      const v = r as { key?: string; op?: string; value?: string };
      return v.key ? `La variable «${v.key}» ${OP_LABELS[v.op ?? ""] ?? "vale"} «${v.value ?? ""}»` : "Comparar una variable (sin configurar)";
    }
    case "metric_compare": {
      const m = r as { metric?: string; op?: string; value?: number };
      return m.metric ? `${METRIC_LABELS[m.metric] ?? m.metric} ${OP_LABELS[m.op ?? ""] ?? "es"} ${m.value ?? ""}` : "Comparar un dato del contacto (sin configurar)";
    }
    case "reward_status": {
      const st = (r as { status?: string }).status;
      return st === "valid" ? "Tiene un premio vigente" : st === "expired" ? "Sus premios están vencidos" : "No tiene ningún premio alcanzado";
    }
    default:
      return "Condición sin configurar";
  }
}

/** Título y detalle de un paso, para su tarjeta. `templates` resuelve la plantilla; `refs`, etiquetas y etapas. */
export function describeStep(
  step: Pick<StepDto, "stepType" | "config">,
  templates: readonly TemplateOption[] = [],
  refs: StepRefs = {}
): { title: string; detail: string | null } {
  const c = step.config;
  if (step.stepType === "add_tag" || step.stepType === "remove_tag") {
    const n = refs.tags?.find((t) => t.id === c.tagId)?.name;
    const verb = step.stepType === "add_tag" ? "Agregar" : "Quitar";
    // Sin etiqueta elegida (un bloque recién creado) no es «ya no existe»: falta elegirla.
    const missing = typeof c.tagId === "string" && c.tagId ? "(ya no existe)" : "(sin elegir)";
    return { title: `${verb} etiqueta ${n ? `«${n}»` : missing}`, detail: null };
  }
  if (step.stepType === "set_stage") {
    const n = refs.stages?.find((st) => st.id === c.stageId)?.name;
    const missing = typeof c.stageId === "string" && c.stageId ? "(ya no existe)" : "(sin elegir)";
    return { title: `Mover a la etapa ${n ? `«${n}»` : missing}`, detail: "No dispara otros flujos de cambio de etapa." };
  }
  if (step.stepType === "wait_reply") {
    const minutes = typeof c.timeoutMinutes === "number" ? c.timeoutMinutes : 7 * 24 * 60;
    const action = (key: string, fallback: BranchAction) => BRANCH_ACTION_LABELS[(c[key] as BranchAction) ?? fallback].toLowerCase();
    return {
      title: `Esperar respuesta (hasta ${describeTimeout(minutes)})`,
      detail: [
        `Confirma → ${action("onConfirmed", "continue")}`,
        `Dice que no → ${action("onDeclined", "stop")}`,
        `Sin respuesta → ${action("onTimeout", "stop")}`,
      ].join(" · "),
    };
  }
  if (step.stepType === "end_flow") {
    return { title: "Terminar flujo", detail: "Cierra esta rama a propósito: el flujo termina aquí y queda en el historial." };
  }
  if (step.stepType === "human_handoff") {
    const note = typeof c.note === "string" && c.note.trim() ? ` Nota: «${clip(c.note, 100)}».` : "";
    return { title: "Pasar la conversación a una persona", detail: `Apaga la IA en esa conversación y avisa en la bandeja.${note}` };
  }
  if (step.stepType === "set_var") {
    const key = typeof c.key === "string" && c.key ? c.key : "(sin nombre)";
    const value = typeof c.value === "string" && c.value ? `«${clip(c.value, 100)}»` : "vacío";
    return { title: `Guardar «${key}» = ${value}`, detail: "Los siguientes pasos la leen con {{vars." + (typeof c.key === "string" && c.key ? c.key : "nombre") + "}}." };
  }
  if (step.stepType === "switch") {
    const cases = Array.isArray(c.cases) ? (c.cases as { label?: string; rule?: Record<string, unknown> }[]) : [];
    return {
      title: `Switch: ${cases.length} ${cases.length === 1 ? "caso" : "casos"} + «Otro»`,
      detail: cases.map((k) => `${k.label ?? "Caso"}: ${describeRule(k.rule, refs)}`).join(" · ") || "Sin casos configurados.",
    };
  }
  if (step.stepType === "code_js") {
    const name = typeof c.name === "string" && c.name.trim() ? c.name.trim() : null;
    const lines = typeof c.code === "string" && c.code.trim() ? c.code.trim().split(/\r?\n/).length : 0;
    return { title: name ?? "Código JavaScript", detail: lines ? `${lines} ${lines === 1 ? "línea" : "líneas"} · aislado, sin red ni acceso a datos` : "Sin código." };
  }
  if (step.stepType === "condition") {
    const t = (c.ifTrue as BranchAction) ?? "continue";
    const f = (c.ifFalse as BranchAction) ?? "stop";
    return {
      title: `Si: ${describeRule(c.rule as Record<string, unknown>, refs)}`,
      detail: `Sí → ${BRANCH_ACTION_LABELS[t].toLowerCase()} · No → ${BRANCH_ACTION_LABELS[f].toLowerCase()}`,
    };
  }
  if (step.stepType === "delay") {
    const amount = typeof c.amount === "number" ? c.amount : 0;
    const window = describeWindow(c.window as Record<string, unknown> | undefined);
    return { title: describeDelay(amount, String(c.unit ?? "")), detail: window ? `Envía ${window}` : null };
  }
  if (step.stepType === "wait_until") {
    const offset = typeof c.offsetMinutes === "number" ? c.offsetMinutes : 0;
    const window = describeWindow(c.window as Record<string, unknown> | undefined);
    const late = WAIT_LATE_LABELS[(c.lateAction as WaitLateAction) ?? "skip_next"] ?? WAIT_LATE_LABELS.skip_next;
    return {
      title: offset === 0 ? "Esperar hasta la hora de la cita" : `Esperar hasta ${describeBookingOffset(offset).toLowerCase()}`,
      detail: [window ? `Envía ${window}` : null, `Si ya pasó: ${late.toLowerCase()}`].filter(Boolean).join(" · "),
    };
  }
  if (step.stepType === "send_whatsapp") {
    const name = typeof c.name === "string" && c.name.trim() ? c.name.trim() : null;
    const content = typeof c.content === "string" && c.content.trim() ? c.content : null;
    const tpl = typeof c.templateId === "string" ? templates.find((t) => t.id === c.templateId) : undefined;
    const parts = [
      content ? `«${clip(content, 140)}»` : null,
      typeof c.templateId === "string" ? `Plantilla: ${tpl ? tpl.name : "ya no existe"}` : null,
      summarizeButtons(c),
    ].filter((p): p is string => p !== null);
    return { title: name ?? stepLabel(step.stepType), detail: parts.join(" · ") || null };
  }
  if (step.stepType === "send_media") {
    const name = typeof c.name === "string" && c.name.trim() ? c.name.trim() : null;
    const m = typeof c.mediaId === "string" && c.mediaId ? refs.media?.find((x) => x.id === c.mediaId) : undefined;
    // Sin archivo elegido (un bloque recién creado) no es «ya no existe»: falta elegirlo.
    const file = !c.mediaId ? "(sin elegir)" : m ? `«${m.nombre}»` : "(ya no existe)";
    const caption = typeof c.caption === "string" && c.caption.trim() ? `«${clip(c.caption, 100)}»` : null;
    return {
      title: name ?? `${m?.tipo === "video" ? "Video" : "Imagen"} ${file}`,
      detail: caption ?? "Sin leyenda. Solo sale con la ventana de 24 h abierta.",
    };
  }
  return { title: stepLabel(step.stepType), detail: "Este tipo de paso todavía no se puede ejecutar." };
}

/* ─── Orden ─── */

/** Separación entre pasos al reordenar: deja hueco para intercalar sin renumerar todo. */
export const STEP_GAP = 100;

/** El orden de ejecución, el mismo del servidor: `position_y`, `position_x` y el id para desempatar. */
export function sortSteps<T extends Pick<StepDto, "id" | "positionX" | "positionY">>(steps: readonly T[]): T[] {
  return [...steps].sort(
    (a, b) => a.positionY - b.positionY || a.positionX - b.positionX || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Dónde cae un paso nuevo: al final de la lista. */
export function nextPositionY(steps: readonly Pick<StepDto, "positionY">[]): number {
  return steps.length === 0 ? 0 : Math.max(...steps.map((s) => s.positionY)) + STEP_GAP;
}

/**
 * Mover el paso `from` a la posición `to`. Devuelve SOLO los pasos que cambian de lugar, con sus
 * posiciones ya normalizadas (una columna: `x = 0`, `y = índice × STEP_GAP`), listos para un PATCH cada uno.
 */
export function reorderPositions(
  steps: readonly Pick<StepDto, "id" | "positionX" | "positionY">[],
  from: number,
  to: number
): { id: string; positionX: number; positionY: number }[] {
  if (from === to || from < 0 || to < 0 || from >= steps.length || to >= steps.length) return [];
  const ordered = sortSteps(steps);
  const [moved] = ordered.splice(from, 1);
  if (!moved) return [];
  ordered.splice(to, 0, moved);
  const next = ordered.map((s, i) => ({ id: s.id, positionX: 0, positionY: i * STEP_GAP }));
  const before = new Map(steps.map((s) => [s.id, s]));
  return next.filter((n) => {
    const b = before.get(n.id);
    return !b || b.positionX !== n.positionX || b.positionY !== n.positionY;
  });
}

/* ─── Encender ─── */

/** Encender exige al menos un paso: la misma regla que el servidor, para avisar antes de pedirlo. */
export function activationBlock(stepCount: number, active: boolean): string | null {
  if (active) return null;
  return stepCount === 0 ? "Agrega al menos un paso para poder encenderlo." : null;
}
