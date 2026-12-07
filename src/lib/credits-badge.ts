import { formatCoinsLabel, UNITS_PER_COIN } from "@/lib/credits";

/**
 * Monedas — el indicador de la cabecera (ícono + cantidad, junto a la campanita) y los textos de la recarga manual.
 * PURO: sin base de datos ni entorno. El servidor entrega `CreditBadgeDto` (`GET /api/credits/balance`) y esto decide
 * qué se pinta; la pantalla no calcula nada de saldo.
 */

/** Con el corte activo, por debajo de tantos turnos del agente el indicador pasa a ámbar. */
export const BADGE_WARN_TURNS = 10;

export type CreditBadgeDto =
  | { enabled: false }
  | {
      enabled: true;
      /** La organización tiene cuenta de monedas. Sin ella no hay saldo que mostrar. */
      metered: boolean;
      unlimited: boolean;
      /** Saldo total en unidades (cuota del plan + recargas). */
      total: number;
      /** Corte activo. En modo sombra es `false` y el indicador nunca alarma. */
      cutEnabled: boolean;
      /** Lo que cuesta un turno del agente (unidades); 0 si no se sabe o no aplica. Solo se llena con el corte activo. */
      turnCost: number;
    };

export type BadgeTone = "neutral" | "warning" | "danger";

export type BadgeView = {
  /** Lo que se escribe junto al ícono: «—», «∞» o la cantidad redondeada. */
  label: string;
  tone: BadgeTone;
  /** Texto del tooltip: el saldo exacto (2 decimales) y, según el caso, qué hacer. */
  tooltip: string;
  /** A dónde lleva: solo quien configura el negocio tiene pantalla de Monedas; el resto, `null` (sin enlace). */
  href: string | null;
};

export const BADGE_HREF = "/ajustes/monedas";

const roundedCoins = (units: number): string => Math.round(units / UNITS_PER_COIN).toLocaleString("es-PE");

/** Qué se pinta, o `null` si no se renderiza nada (monedas apagadas o sin respuesta). */
export function badgeView(dto: CreditBadgeDto | null | undefined, opts: { canConfigure: boolean }): BadgeView | null {
  if (!dto || !dto.enabled) return null;
  const href = opts.canConfigure ? BADGE_HREF : null;
  const who = opts.canConfigure ? "Toca para ver tus monedas." : "Consulta a quien administra tu cuenta.";

  if (!dto.metered) {
    return { label: "—", tone: "neutral", href, tooltip: `Tu plan aún no tiene monedas asignadas. ${who}` };
  }
  if (dto.unlimited) {
    return { label: "∞", tone: "neutral", href, tooltip: `Tu plan no tiene tope de monedas. ${who}` };
  }

  const exact = formatCoinsLabel(dto.total);
  const label = roundedCoins(dto.total);

  // Modo sombra: las monedas se miden pero no detienen nada, así que nunca se alarma.
  if (!dto.cutEnabled) {
    return { label, tone: "neutral", href, tooltip: `Saldo: ${exact}. Por ahora se miden pero no detienen nada. ${who}` };
  }

  if (dto.total <= 0) {
    return { label, tone: "danger", href, tooltip: `Saldo: ${exact}. Sin monedas tu agente está en pausa y las plantillas no salen. ${who}` };
  }
  if (dto.turnCost > 0 && dto.total < dto.turnCost * BADGE_WARN_TURNS) {
    return { label, tone: "warning", href, tooltip: `Saldo: ${exact}. Te quedan pocas monedas. ${who}` };
  }
  return { label, tone: "neutral", href, tooltip: `Saldo: ${exact}. ${who}` };
}

/* ───────────────────────── Recarga manual (CULQI apagado) ───────────────────────── */

export type ContactLink = { href: string; kind: "whatsapp" | "mail" | "web"; label: string };

/**
 * La forma de pedir una recarga a mano, desde `CREDITS_CONTACT_URL`: un enlace `https://` (p. ej. `https://wa.me/…`),
 * `http://` o `mailto:`. Cualquier otra cosa (`javascript:`, `data:`, texto suelto) se descarta: es una instancia
 * que escribe un operador, pero el valor termina en un `href`.
 */
export function parseContactUrl(raw: string | null | undefined): ContactLink | null {
  const v = (raw ?? "").trim();
  if (!v || v.length > 300) return null;
  if (/^mailto:[^\s<>"']+@[^\s<>"']+$/i.test(v)) return { href: v, kind: "mail", label: "Escribir por correo" };
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (host === "wa.me" || host.endsWith(".whatsapp.com") || host === "whatsapp.com") {
    return { href: u.toString(), kind: "whatsapp", label: "Escribir por WhatsApp" };
  }
  return { href: u.toString(), kind: "web", label: "Pedir una recarga" };
}

/** El bloque de «recargar a mano» de Ajustes → Monedas. */
export const MANUAL_RECHARGE = {
  title: "Recarga manual",
  text: "Por ahora las recargas se asignan a mano: escríbenos, dinos cuántas monedas necesitas y las agregamos a tu cuenta. Las recargas no vencen.",
  noContact: "Pide la recarga a quien administra la plataforma: las monedas se agregan a mano a tu cuenta.",
} as const;

/** Lo que se le dice a quien se quedó sin monedas, válido con o sin Culqi: nunca manda a un botón que no existe. */
export const ASK_RECHARGE_HINT = "Pide una recarga a quien administra tu cuenta o espera la renovación de tu plan.";
