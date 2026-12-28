import { z } from "zod";

/**
 * Segmentos (Paso 2) — contrato del registro estructurado de interés (`contact_interest`). Puro: lo comparten la
 * capa de servidor, las pruebas y, más adelante, la API/UI del marcado manual.
 */

export const FUENTES_INTERES = ["ad", "agent", "manual"] as const;
export type FuenteInteres = (typeof FUENTES_INTERES)[number];

/** Cómo se lee cada fuente en la pantalla (lenguaje de negocio). */
export const FUENTE_INTERES_TEXTO: Record<FuenteInteres, string> = {
  ad: "Anuncio",
  agent: "Conversación",
  manual: "Marcado a mano",
};

/** El destino del interés: un servicio O una oferta (combo), nunca los dos ni ninguno. */
export const registrarInteresSchema = z
  .object({
    contactId: z.string().min(1),
    serviceId: z.string().min(1).nullish(),
    comboId: z.string().min(1).nullish(),
    source: z.enum(FUENTES_INTERES),
    /** Referencia de la fuente (el id del anuncio, la conversación…). Acotada: es solo para rastrear. */
    sourceRef: z.string().trim().min(1).max(200).nullish(),
  })
  .strict()
  .refine((v) => !!v.serviceId !== !!v.comboId, {
    message: "Indica un servicio o una oferta, no los dos ni ninguno",
    path: ["serviceId"],
  });

export type RegistrarInteresInput = z.infer<typeof registrarInteresSchema>;

/** Por qué no se registró (nada de esto es un error de la persona: son guardas). */
export type MotivoNoRegistrado = "invalid" | "contact_not_found" | "target_not_found";

export type ResultadoInteres =
  | { ok: true; creado: boolean }
  | { ok: false; motivo: MotivoNoRegistrado };

/** Un interés ya registrado, listo para mostrar. */
export type InteresDto = {
  id: string;
  serviceId: string | null;
  comboId: string | null;
  /** Nombre del servicio u oferta ("" si ya no existe). */
  nombre: string;
  tipo: "servicio" | "oferta";
  source: FuenteInteres;
  firstSeenAt: string;
  lastSeenAt: string;
};
