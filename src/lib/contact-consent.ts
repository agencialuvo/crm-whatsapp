import { z } from "zod";

/**
 * Permiso para escribirle por WhatsApp (el «opt-in»): cómo lo dio la persona. Lo exigen las campañas de promoción
 * (`whatsapp_consent_*`); el seguimiento no. Una sola lista para la API, la ficha y la importación.
 */
export const CONSENT_SOURCES = ["presencial", "formulario", "mensaje", "otro"] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];
export const consentSourceSchema = z.enum(CONSENT_SOURCES);

export const CONSENT_LABELS: Record<ConsentSource, string> = {
  presencial: "En persona",
  formulario: "En un formulario",
  mensaje: "Por mensaje",
  otro: "Otro medio",
};

/** «Aceptó recibir promociones por WhatsApp (en persona) el 3 de enero.» o `null` si no hay permiso. */
export function consentSummary(at: string | Date | null | undefined, source: string | null | undefined): string | null {
  if (!at) return null;
  const label = CONSENT_LABELS[source as ConsentSource];
  const fecha = new Date(at).toLocaleDateString("es", { day: "numeric", month: "long", year: "numeric" });
  return `${label ? `${label}, el` : "El"} ${fecha}`;
}
