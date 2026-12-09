import { z } from "zod";
import { REWARD_EXPIRY_MAX_DAYS } from "@/lib/loyalty-expiry";

/** Contratos de la API de fidelización (compartidos cliente/servidor). */

export const LOYALTY_TYPES = ["earned", "redeemed", "birthday_excluded", "adjusted"] as const;

/** El ajuste manual cambia el saldo a mano: queda siempre con su motivo, para auditoría. */
export const MIN_ADJUST_NOTE = 3;

/** Qué cliente: por id del CRM o por celular (dígitos con código de país). Uno de los dos. */
export const loyaltyCardQuerySchema = z
  .object({
    contactId: z.string().trim().min(1).max(64).optional(),
    phone: z
      .string()
      .trim()
      .regex(/^\d{7,15}$/, "Celular en dígitos, con código de país (ej. 51987654321)")
      .optional(),
  })
  .refine((v) => Boolean(v.contactId) !== Boolean(v.phone), "Indica contactId o phone (uno solo)");

export const loyaltyTransactionInputSchema = z
  .object({
    contactId: z.string().trim().min(1).max(64),
    type: z.enum(LOYALTY_TYPES),
    staffId: z.string().trim().min(1).max(64).nullish(),
    notes: z.string().trim().max(200).nullish(),
    /** Solo `adjusted`: sellos a sumar (+) o quitar (−). */
    stampsChange: z.number().int().min(-100).max(100).optional(),
    /** Solo `redeemed`: el hito que se canjea (su número de sellos). Sin él, el mejor alcanzado. */
    milestoneStamps: z.number().int().min(1).max(100).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type !== "redeemed" && v.milestoneStamps !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["milestoneStamps"],
        message: "milestoneStamps solo aplica al tipo redeemed",
      });
    }
    if (v.type === "adjusted" && (v.notes ?? "").length < MIN_ADJUST_NOTE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["notes"],
        message: `Escribe el motivo del ajuste (mínimo ${MIN_ADJUST_NOTE} caracteres)`,
      });
    }
    if (v.type === "adjusted" && !v.stampsChange) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stampsChange"],
        message: "El ajuste necesita un número de sellos distinto de 0",
      });
    }
    if (v.type !== "adjusted" && v.stampsChange !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stampsChange"],
        message: "stampsChange solo aplica al tipo adjusted",
      });
    }
  });
export type LoyaltyTransactionInput = z.infer<typeof loyaltyTransactionInputSchema>;

export const REWARD_TYPES = ["service_free", "percentage_discount", "product_free"] as const;
export type RewardType = (typeof REWARD_TYPES)[number];

export const REWARD_TYPE_LABELS: Record<RewardType, string> = {
  service_free: "Servicio gratis",
  percentage_discount: "Descuento porcentual",
  product_free: "Producto gratis",
};

export const MAX_STAMPS_REQUIRED = 50;

export const MAX_MILESTONES = 10;

/** El nombre del premio cuando no se escribió uno: así una tarjeta nunca muestra un premio sin nombre. */
export function defaultRewardTitle(rewardType: RewardType, discountPercentage?: number | null): string {
  if (rewardType === "percentage_discount") {
    return discountPercentage ? `${discountPercentage}% de descuento` : "Descuento";
  }
  return rewardType === "service_free" ? "Servicio gratis" : "Producto gratis";
}

/** Lista de servicios elegidos (sin repetir). Vacía = «todos». */
export const serviceIdListSchema = z
  .array(z.string().trim().min(1).max(64))
  .max(500, "Demasiados servicios")
  .transform((ids) => [...new Set(ids)]);

/** Solo un descuento o un servicio gratis se canjea «en» ciertos servicios; un producto, no. */
export function canRestrictServices(rewardType: RewardType): boolean {
  return rewardType === "service_free" || rewardType === "percentage_discount";
}

/** Los servicios de un premio, juntando el formato nuevo y el anterior. */
export function restrictedServices(m: { serviceIds?: string[]; serviceIdRestriction?: string | null }): string[] {
  return [...new Set([...(m.serviceIds ?? []), ...(m.serviceIdRestriction ? [m.serviceIdRestriction] : [])])];
}

/** Un premio por hito: se desbloquea al llegar al sello `stamps`. */
export const loyaltyMilestoneSchema = z
  .object({
    stamps: z
      .number({
        required_error: "Escribe en qué sello se gana",
        invalid_type_error: "Escribe en qué sello se gana",
      })
      .int("Debe ser un número entero")
      .min(1, "Mínimo 1 sello")
      .max(MAX_STAMPS_REQUIRED, `Máximo ${MAX_STAMPS_REQUIRED} sellos`),
    /** Opcional: sin título se usa el nombre del tipo de premio (ver `defaultRewardTitle`). */
    title: z.string().trim().max(120, "Máximo 120 caracteres").nullish(),
    rewardType: z.enum(REWARD_TYPES),
    /** Solo con `percentage_discount`. */
    discountPercentage: z
      .number({ invalid_type_error: "Escribe el porcentaje" })
      .int("Debe ser un número entero")
      .min(0, "Mínimo 0%")
      .max(100, "Máximo 100%")
      .nullish()
      .transform((v) => v ?? undefined),
    /** Formato anterior (un solo servicio). Se acepta y se pliega en `serviceIds`. */
    serviceIdRestriction: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .nullish()
      .transform((v) => v ?? undefined),
    /** Servicios donde se canjea el premio (descuento o servicio gratis); vacío = cualquiera. */
    serviceIds: serviceIdListSchema.optional(),
    /** Vigencia opcional: días que vale el premio desde que se desbloquea. Vacío = no vence. */
    expiresInDays: z
      .number({ invalid_type_error: "Escribe los días de vigencia" })
      .int("Debe ser un número entero")
      .min(1, "Mínimo 1 día")
      .max(REWARD_EXPIRY_MAX_DAYS, `Máximo ${REWARD_EXPIRY_MAX_DAYS} días`)
      .nullish()
      .transform((v) => v ?? undefined),
  })
  .superRefine((v, ctx) => {
    if (v.rewardType === "percentage_discount" && v.discountPercentage == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["discountPercentage"],
        message: "Escribe el porcentaje de descuento",
      });
    }
  })
  // Cada tipo guarda solo lo suyo.
  .transform((v) => ({
    stamps: v.stamps,
    title: v.title || defaultRewardTitle(v.rewardType, v.discountPercentage),
    rewardType: v.rewardType,
    ...(v.rewardType === "percentage_discount" && v.discountPercentage != null
      ? { discountPercentage: v.discountPercentage }
      : {}),
    ...(canRestrictServices(v.rewardType) && restrictedServices(v).length > 0
      ? { serviceIds: restrictedServices(v) }
      : {}),
    ...(v.expiresInDays != null ? { expiresInDays: v.expiresInDays } : {}),
  }));
export type LoyaltyMilestoneDto = z.output<typeof loyaltyMilestoneSchema>;

/** La configuración del programa (PUT /api/loyalty/settings). */
export const loyaltySettingsInputSchema = z
  .object({
    milestones: z
      .array(loyaltyMilestoneSchema)
      .min(1, "Agrega al menos un premio")
      .max(MAX_MILESTONES, `Máximo ${MAX_MILESTONES} premios`),
    cardTitle: z.string().trim().min(1, "Ponle un nombre a la tarjeta").max(40, "Máximo 40 caracteres"),
    brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Color HEX de 6 dígitos (ej. #111827)"),
    /** Imagen de la biblioteca de medios que dibuja cada sello (`null` = el palomito por defecto). */
    stampIconMediaId: z.string().trim().min(1).max(64).nullish(),
    /** Interruptor del programa; sin enviarlo, queda como estaba. */
    enabled: z.boolean().optional(),
    /** @deprecated Ya no se usa: el sello se gana por monto mínimo, sin importar el servicio. Se acepta y se ignora. */
    eligibleServiceIds: serviceIdListSchema.optional(),
    /** Monto mínimo de la venta (centavos) para ganar un sello; 0 = cualquier venta; sin enviarlo, queda como estaba. */
    minStampAmountCents: z
      .number({ invalid_type_error: "Escribe el monto mínimo" })
      .int("El monto debe estar en centavos enteros")
      .min(0, "El monto mínimo no puede ser negativo")
      .max(100_000_000, "El monto mínimo es demasiado alto")
      .optional(),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<number>();
    v.milestones.forEach((m, i) => {
      if (seen.has(m.stamps)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["milestones", i, "stamps"],
          message: "Ya hay un premio en ese sello",
        });
      }
      seen.add(m.stamps);
    });
  });
export type LoyaltySettingsInput = z.output<typeof loyaltySettingsInputSchema>;

/** Los hitos de menor a mayor sello (no muta el original). */
export function sortMilestones<T extends { stamps: number }>(milestones: readonly T[]): T[] {
  return [...milestones].sort((a, b) => a.stamps - b.stamps);
}

export interface MilestoneProgress<T extends { stamps: number }> {
  /** El premio final: el hito de más sellos (cierra la tarjeta). */
  final: T | null;
  /** Hitos alcanzados con los sellos actuales, de menor a mayor. */
  reached: T[];
  /** El siguiente hito por alcanzar (`null` si ya se alcanzaron todos). */
  next: T | null;
  /** El mejor premio que se puede canjear hoy (el alcanzado de más sellos). */
  best: T | null;
  /** Sellos que faltan para `next` (0 si no hay). */
  stampsRemaining: number;
}

/** Qué hitos alcanzó una tarjeta con `stamps` sellos. Pura: la usan el servidor y la pantalla. */
export function milestoneProgress<T extends { stamps: number }>(
  milestones: readonly T[],
  stamps: number
): MilestoneProgress<T> {
  const sorted = sortMilestones(milestones);
  const reached = sorted.filter((m) => m.stamps <= stamps);
  const next = sorted.find((m) => m.stamps > stamps) ?? null;
  return {
    final: sorted[sorted.length - 1] ?? null,
    reached,
    next,
    best: reached[reached.length - 1] ?? null,
    stampsRemaining: next ? next.stamps - stamps : 0,
  };
}

/** Sellos que le faltan a una tarjeta para su próximo premio; `null` si ya alcanzó todos (o el programa no tiene hitos). */
export function stampsToNextMilestone(milestones: readonly { stamps: number }[], stamps: number): number | null {
  const next = milestoneProgress(milestones, stamps).next;
  return next ? next.stamps - stamps : null;
}

/** Lo que Caja informa tras sellar una venta. */
export type SaleLoyaltyDto = {
  /** `earned` = +1 sello; `birthday_excluded` = descuento de cumpleaños, no suma; `redeemed` = canje de un premio. */
  type: "earned" | "birthday_excluded" | "redeemed";
  currentStamps: number;
  /** Sellos del premio final (cierra la tarjeta). */
  stampsRequired: number;
  rewardReady: boolean;
  rewardJustUnlocked: boolean;
  /** Título del premio que se acaba de desbloquear (el de más sellos si fueron varios). */
  unlockedTitle: string | null;
};

/** La respuesta de `GET /api/loyalty/card` tal como llega por JSON (las fechas, en ISO). */
export type LoyaltyTransactionDto = {
  id: string;
  type: (typeof LOYALTY_TYPES)[number];
  stampsChange: number;
  notes: string | null;
  createdAt: string;
};

export type LoyaltyCardViewDto = {
  settings: {
    milestones: LoyaltyMilestoneDto[];
    cardTitle: string;
    brandColor: string;
    stampIconMediaId: string | null;
    /** El programa está encendido (apagado, no se suman ni se canjean sellos). */
    enabled: boolean;
    /** Monto mínimo (centavos) para ganar un sello; 0 = cualquier venta. */
    minStampAmountCents: number;
    /** Ruta pública del icono de los sellos (`null` = palomito por defecto). */
    stampIconUrl: string | null;
  };
  card: { currentStamps: number; totalStampsEarned: number; totalRewardsRedeemed: number } | null;
  contact: { id: string; name: string; phone: string | null };
  /** Quien consulta puede ajustar sellos a mano (dueño o administrador). */
  canAdjust: boolean;
  /** Hay al menos un premio canjeable hoy. */
  rewardReady: boolean;
  /** Sellos que faltan para el siguiente hito (0 si ya los alcanzó todos). */
  stampsRemaining: number;
  /** Premios alcanzados y canjeables hoy (cada canje descuenta los sellos de su hito). */
  availableMilestones: LoyaltyMilestoneDto[];
  nextMilestone: LoyaltyMilestoneDto | null;
  recent: LoyaltyTransactionDto[];
};

export const LOYALTY_TYPE_LABELS: Record<(typeof LOYALTY_TYPES)[number], string> = {
  earned: "Sello ganado",
  redeemed: "Premio canjeado",
  birthday_excluded: "Cumpleaños (sin sello)",
  adjusted: "Ajuste",
};

/** La frase de Caja tras cobrar: cómo quedó la tarjeta de fidelidad (vacía si no hubo). */
export function loyaltyNotice(result: { loyalty: SaleLoyaltyDto | null }): string {
  const l = result.loyalty;
  if (!l) return "";
  if (l.type === "birthday_excluded") return " Descuento de cumpleaños: no suma sello.";
  if (l.type === "redeemed") return ` Premio canjeado. Le quedan ${l.currentStamps} sellos.`;
  if (l.rewardJustUnlocked) {
    const what = l.unlockedTitle ? `: ${l.unlockedTitle}` : "";
    return ` ¡Premio de fidelidad desbloqueado${what}! (${l.currentStamps}/${l.stampsRequired} sellos)`;
  }
  return ` Sello ${l.currentStamps}/${l.stampsRequired}.`;
}

/* ---------------------- Marketing: campaña de cumpleaños ---------------------- */

export const BIRTHDAY_DEFAULT_PERCENTAGE = 20;

/** Ajustes → Marketing → Campaña de cumpleaños (PUT /api/loyalty/birthday). */
export const birthdayCampaignInputSchema = z.object({
  enabled: z.boolean(),
  percentage: z
    .number({ required_error: "Escribe el porcentaje", invalid_type_error: "Escribe el porcentaje" })
    .int("Debe ser un número entero")
    .min(0, "Mínimo 0%")
    .max(100, "Máximo 100%"),
  /** Servicios con descuento de cumpleaños; vacío = todos. */
  serviceIds: serviceIdListSchema,
});
export type BirthdayCampaignInput = z.output<typeof birthdayCampaignInputSchema>;

/** La campaña tal como la leen Ajustes y Caja. */
export type BirthdayCampaignDto = {
  enabled: boolean;
  percentage: number;
  serviceIds: string[];
};

/** Un ítem vendido: un servicio o una oferta (las ofertas también son servicios del negocio). */
export type SoldItemRef = { serviceId: string | null; comboId?: string | null };

/** ¿Este ítem está en la lista? Las listas guardan ids de servicios (`srv_…`) y de ofertas (`cmb_…`) juntos. */
function itemIsListed(list: readonly string[], i: SoldItemRef): boolean {
  return (i.serviceId !== null && list.includes(i.serviceId)) || (!!i.comboId && list.includes(i.comboId));
}

/**
 * ¿El descuento de cumpleaños aplica a estos ítems? Sin lista, a todo; con lista, SOLO si cada ítem
 * (servicio u oferta) está marcado. Un «Otro» no cuenta: no se sabe qué rebaja.
 */
export function birthdayAllowsItems(allowedIds: readonly string[], items: readonly SoldItemRef[]): boolean {
  if (items.length === 0) return false;
  if (allowedIds.length === 0) return true;
  return items.every((i) => itemIsListed(allowedIds, i));
}

/**
 * Cuánto rebaja el descuento de cumpleaños sobre una base, en centavos enteros: `round(base × pct / 100)`.
 * La base es SIEMPRE la suma de los ítems (precio de catálogo, o el monto escrito en un servicio variable u «Otro»),
 * nunca un monto ya rebajado. Lo usan Caja (para mostrar el monto) y el servidor (para validarlo): dan lo mismo.
 */
export function birthdayDiscountCents(baseCents: number, percentage: number): number {
  if (!Number.isFinite(baseCents) || baseCents <= 0) return 0;
  const pct = Math.min(Math.max(Number.isFinite(percentage) ? percentage : 0, 0), 100);
  return Math.round((baseCents * pct) / 100);
}

/** El monto a cobrar con el descuento de cumpleaños: base − descuento. */
export function birthdayDiscountedCents(baseCents: number, percentage: number): number {
  return baseCents - birthdayDiscountCents(baseCents, percentage);
}

/**
 * ¿La venta suma sello? Sin lista, siempre; con lista, si AL MENOS un ítem (servicio u oferta) da sello
 * (el resto de la venta no quita el sello).
 */
export function stampsAllowItems(eligibleIds: readonly string[], items: readonly SoldItemRef[]): boolean {
  if (eligibleIds.length === 0) return true;
  return items.some((i) => itemIsListed(eligibleIds, i));
}

/**
 * ¿Esta venta gana 1 sello? Es UNA sola regla para todos los servicios y ofertas: el monto cobrado iguala o
 * supera el mínimo de la tarjeta (0 = cualquier venta). El tipo de servicio no cuenta.
 */
export function saleEarnsStamp(minAmountCents: number, amountCents: number): boolean {
  return amountCents >= minAmountCents;
}

/** Vista previa de SOLO LECTURA: ventas que hoy cumplirían las reglas y no tienen sello (no otorga nada). */
export type UnstampedSalesPreviewDto = {
  /** `false`: el programa está apagado y no se cuenta nada. */
  enabled: boolean;
  minAmountCents: number;
  timezone: string;
  /** El rango pedido (días del negocio, inclusivos); `null` = sin límite por ese lado. */
  range: { from: string | null; to: string | null };
  totals: {
    sales: number;
    /** Clientes distintos con al menos una de esas ventas. */
    contacts: number;
    amountCents: number;
    /** Primer y último día (AAAA-MM-DD) entre esas ventas. */
    firstDay: string | null;
    lastDay: string | null;
  };
  /** Del mes más reciente al más antiguo (`AAAA-MM`, en la zona del negocio). */
  byMonth: { month: string; sales: number; contacts: number; amountCents: number }[];
};

export const REGULARIZE_DEFAULT_LIMIT = 200;
export const REGULARIZE_MAX_LIMIT = 500;

/** Resultado de regularizar ventas anteriores (POST /api/loyalty/regularize). No dispara automatizaciones. */
export type RegularizeResultDto = {
  /** Ventas que entraron en esta pasada (≤ tope). */
  requested: number;
  /** Sellos otorgados. */
  stamped: number;
  /** Se saltaron porque ya no cumplían o ya tenían sello al revisarlas (nada se duplica). */
  skipped: number;
  failed: number;
  /** Quedan más ventas elegibles que el tope: se puede repetir la acción tras revisar la vista previa. */
  hasMore: boolean;
  /** Ventas elegibles que siguen sin sello tras esta pasada. */
  remaining: number;
};

/** Por qué una venta no tiene sello (lo que se le muestra al negocio, en lenguaje neutro). */
export const NO_STAMP_REASONS = ["disabled", "no_contact", "birthday", "redeemed", "below_min"] as const;
export type NoStampReason = (typeof NO_STAMP_REASONS)[number];

/**
 * El motivo por el que una venta SIN sello no lo tiene, según las reglas de HOY. Pura y solo informativa: no
 * decide nada ni cambia datos. Orden: lo que impide sellar siempre (programa apagado, sin cliente, descuento de
 * cumpleaños, canje) va antes que el monto. `null` = con las reglas actuales sí cumpliría (p. ej. se cobró antes
 * de encender el programa o con un mínimo mayor, y no se reevalúa sola).
 */
export function noStampReason(p: {
  enabled: boolean;
  minAmountCents: number;
  amountCents: number;
  hasContact: boolean;
  birthday: boolean;
  redeemed: boolean;
}): NoStampReason | null {
  if (!p.enabled) return "disabled";
  if (!p.hasContact) return "no_contact";
  if (p.birthday) return "birthday";
  if (p.redeemed) return "redeemed";
  if (!saleEarnsStamp(p.minAmountCents, p.amountCents)) return "below_min";
  return null;
}

/** Texto para el detalle de una venta sin sello. */
export function noStampReasonText(reason: NoStampReason | null): string {
  switch (reason) {
    case "disabled":
      return "El programa de fidelización está apagado, por eso esta venta no suma sello.";
    case "no_contact":
      return "No tiene cliente identificado: sin cliente no se puede sumar sello.";
    case "birthday":
      return "Lleva el descuento de cumpleaños: esas ventas no suman sello.";
    case "redeemed":
      return "Canjeó un premio de la tarjeta: esa venta no suma sello.";
    case "below_min":
      return "Su monto está por debajo del mínimo para ganar sello que hoy tiene el programa.";
    default:
      return "Cumple las reglas actuales, pero no tiene sello: se cobró antes de encender el programa o con otra regla. Los sellos no se recalculan solos sobre ventas anteriores; se otorga al editar la venta con un cambio real.";
  }
}
