import { z } from "zod";

/**
 * Consentimiento para recibir WhatsApp del negocio («Aceptó recibir WhatsApp»). Reglas puras, compartidas por la
 * pantalla, las rutas y la carga masiva.
 *
 * - Desmarcado por defecto. Nada lo marca solo: ni el origen «conocido», ni tener chat, ni una venta en Caja.
 * - Marcarlo exige decir CÓMO se obtuvo; se guarda la fecha y quién lo registró.
 * - Hoy solo lo exige escribirle PRIMERO a quien no tiene chat. A quien ya tiene chat no le cambia nada.
 */

export const CONSENT_SOURCES = ["presencial", "formulario", "mensaje", "otro"] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

export const CONSENT_SOURCE_LABELS: Record<ConsentSource, string> = {
  presencial: "Lo aceptó en persona",
  formulario: "Formulario o ficha firmada",
  mensaje: "Lo pidió por mensaje",
  otro: "Otro",
};

/** Lo que manda la pantalla: marcado o no y, si está marcado, cómo se obtuvo. */
export const consentInputSchema = z
  .object({
    accepted: z.boolean(),
    source: z.enum(CONSENT_SOURCES).nullish(),
  })
  .refine((v) => !v.accepted || !!v.source, {
    message: "Indica cómo aceptó recibir WhatsApp",
    path: ["source"],
  });
export type ConsentInput = z.infer<typeof consentInputSchema>;

export type ConsentState = { at: Date | null; source: ConsentSource | null; by: string | null };

export type ConsentColumns = {
  whatsappConsentAt: Date | null;
  whatsappConsentSource: ConsentSource | null;
  whatsappConsentBy: string | null;
};

/**
 * Qué columnas cambiar. `null` = nada cambia (volver a marcarlo igual no reescribe la fecha ni quién lo registró).
 * Cambiar solo la forma sí la reescribe: es un registro nuevo de quien lo cambia.
 */
export function consentChange(input: ConsentInput, current: ConsentState, userId: string | null, now: Date): ConsentColumns | null {
  if (!input.accepted) {
    if (!current.at) return null;
    return { whatsappConsentAt: null, whatsappConsentSource: null, whatsappConsentBy: null };
  }
  if (current.at && current.source === input.source) return null;
  return { whatsappConsentAt: now, whatsappConsentSource: input.source!, whatsappConsentBy: userId };
}

/** Lo que ve la pantalla de un contacto. */
export type ConsentDto = { accepted: boolean; at: string | null; source: ConsentSource | null; byName: string | null };

export function consentDto(row: { at: Date | null; source: string | null; byName?: string | null }): ConsentDto {
  const source = (CONSENT_SOURCES as readonly string[]).includes(row.source ?? "") ? (row.source as ConsentSource) : null;
  return { accepted: !!row.at, at: row.at?.toISOString() ?? null, source: row.at ? source : null, byName: row.at ? (row.byName ?? null) : null };
}

/* ─── Carga masiva ─── */

const YES = new Set(["si", "sí", "s", "x", "1", "true", "yes", "acepta", "aceptó", "acepto"]);
const NO = new Set(["", "no", "n", "0", "false"]);

/** «acepta_whatsapp»: sí/no. Vacío = no (nunca se asume). Otra cosa = error de la fila. */
export function parseConsentCell(raw: unknown): { ok: true; accepted: boolean } | { ok: false } {
  const v = String(raw ?? "").trim().toLowerCase();
  if (YES.has(v)) return { ok: true, accepted: true };
  if (NO.has(v)) return { ok: true, accepted: false };
  return { ok: false };
}

const SOURCE_ALIASES: Record<string, ConsentSource> = {
  presencial: "presencial",
  "en persona": "presencial",
  persona: "presencial",
  local: "presencial",
  formulario: "formulario",
  ficha: "formulario",
  mensaje: "mensaje",
  whatsapp: "mensaje",
  otro: "otro",
};

/** «forma_consentimiento»: obligatoria cuando acepta. */
export function parseConsentSource(raw: unknown): ConsentSource | null {
  const v = String(raw ?? "").trim().toLowerCase();
  return SOURCE_ALIASES[v] ?? null;
}
