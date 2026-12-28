import type { CSSProperties } from "react";
import { resolveAppointmentTheme } from "@/lib/category-color";
import type { BookingListItem } from "@/server/agenda/queries";

/** 215 — Cómo se ve y cómo se nombra una cita, igual en las cuatro vistas. */

export type Booking = BookingListItem;

export const STATUS_LABEL: Record<Booking["status"], string> = {
  agendada: "Agendada",
  realizada: "Realizada",
  no_show: "No asistió",
  cancelada: "Cancelada",
  pendiente_pago: "Pendiente de pago",
};

/** Una cita agendada cuya asistencia ya se confirmó (a mano o por el cliente). */
export function isConfirmed(b: Booking): boolean {
  return b.kind === "session" && b.status === "agendada" && !!b.confirmedAt;
}

/**
 * Paso 3 — Cómo va su publicación en Google Calendar, en una línea. `null` si no aplica (sincronización
 * apagada, cita de prueba o bloqueo). `canRetry`: se ofrece «Reintentar» cuando falló y ya no se reintenta
 * sola (agotó intentos, o Google se desconectó).
 */
export function calendarSyncLine(b: Booking): { text: string; tone: "ok" | "wait" | "error"; canRetry: boolean } | null {
  const s = b.calendarSync;
  if (!s || b.kind !== "session") return null;
  if (s.status === "synced") {
    return { text: b.status === "cancelada" ? "Quitada de Google Calendar" : "Publicada en Google Calendar", tone: "ok", canRetry: false };
  }
  if (s.status === "pending") return { text: "Publicándose en Google Calendar…", tone: "wait", canRetry: false };
  return {
    text: s.willRetry
      ? `Google Calendar falló; se reintentará sola. ${s.error ?? ""}`.trim()
      : `No se publicó en Google Calendar. ${s.error ?? ""}`.trim(),
    tone: "error",
    canRetry: !s.willRetry,
  };
}

/**
 * Mejora 1: la cita (activa) cae sobre un horario ocupado en el Google Calendar conectado. Solo avisa: la
 * cita sigue en pie. Devuelve el tramo de Google a mostrar, o null.
 */
export function googleConflictOf(b: Booking): { startUtc: string; endUtc: string } | null {
  return b.kind === "session" && b.status === "agendada" ? b.googleConflict : null;
}

/** Un bloqueo no se "agenda" ni se "cancela": está activo o se quitó. */
export function statusLabel(b: Booking): string {
  if (b.kind === "block") return b.status === "cancelada" ? "Quitado" : "Activo";
  if (isConfirmed(b)) return "Confirmada";
  return STATUS_LABEL[b.status];
}

/** Lo que se lee en la rejilla: el contacto o, en un bloqueo, su nota. */
export function bookingTitle(b: Booking): string {
  if (b.kind === "block") return b.notes?.trim() || "Bloqueo";
  return b.contact?.name.trim() || "Sin contacto";
}

/**
 * Color por estado, solo con tokens (regla 1 de `tailwind.config.ts`). Lo que
 * viene es relleno del acento, como un evento de Google; lo que ya pasó se
 * apaga a su tinta de estado para que la semana se lea de un vistazo.
 */
export function bookingTone(b: Booking): { box: string; dot: string } {
  if (b.status === "cancelada") {
    return {
      box: "border-dashed border-border-strong bg-subtle text-text-3 line-through",
      dot: "bg-text-4",
    };
  }
  if (b.kind === "block") {
    return { box: "booking-hatch border-border-strong text-text-2", dot: "bg-text-3" };
  }
  if (b.status === "realizada") {
    return { box: "border-success-soft bg-success-tint text-success-text", dot: "bg-success" };
  }
  if (b.status === "no_show") {
    return { box: "border-warning-soft bg-warning-tint text-warning-text", dot: "bg-warning" };
  }
  return { box: "border-transparent bg-brand text-brand-fg", dot: "bg-brand" };
}

/**
 * Indicador de la CATEGORÍA del servicio de una cita (punto con aro blanco, visible sobre cualquier fondo de
 * estado). `null` si no es una cita o su servicio no tiene categoría con color: ahí vale solo el color de estado.
 */
export function categoryDotStyle(b: Booking): CSSProperties | null {
  if (b.kind !== "session" || !b.categoryColor) return null;
  const theme = resolveAppointmentTheme(b);
  return { backgroundColor: theme.borderAccent, boxShadow: "0 0 0 1.5px #FFFFFF" };
}

/**
 * El proveedor falló al crear la reunión: la cita existe y lo único que falta
 * es el enlace, que se reintenta desde el panel. En esta edición la entrega
 * es eso —el enlace del conector—; no hay más estados que vigilar.
 */
export function canRetrySync(b: Booking): boolean {
  return b.linkPending && b.status !== "cancelada";
}

/** Aviso pequeño en la rejilla: la cita quedó sin enlace de la reunión. */
export function hasDeliveryIssue(b: Booking): boolean {
  return canRetrySync(b);
}
