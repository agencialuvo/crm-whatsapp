import { z } from "zod";
import { cleanSocials, isEmail, normalizeUrl, whatsappHref, SOCIAL_KEYS, type SocialKey, type Socials } from "@/lib/business-page";

/**
 * Perfil del negocio (Ajustes → Negocio → Perfil): lo que el negocio dice de sí mismo y es público o casi.
 * Vive en `organization.metadata.profile` (junto a `branding`), sin tabla propia: son pocos datos, de una sola fila por
 * organización, y nada los consulta en masa. Todo es opcional: un campo vacío no rompe ninguna vista pública.
 *
 * Es el VALOR POR DEFECTO de la Página de negocio: lo que la página no escriba por su cuenta (dirección, contacto,
 * redes, «sobre nosotros»), lo toma de aquí.
 */

export const MODALITIES = ["presencial", "virtual", "ambas"] as const;
export type AttentionModality = (typeof MODALITIES)[number];

export const MODALITY_LABELS: Record<AttentionModality, string> = {
  presencial: "Presencial",
  virtual: "Virtual",
  ambas: "Presencial y virtual",
};

export const PROFILE_LIMITS = {
  description: 600,
  address: 200,
  reference: 200,
  phone: 30,
  whatsappMessage: 300,
  email: 120,
  url: 300,
} as const;

export type BusinessProfile = {
  description: string;
  modality: AttentionModality;
  address: string;
  reference: string;
  mapUrl: string;
  /** «Celular público»: un solo número; si `hasWhatsapp`, también es el de WhatsApp. */
  phone: string;
  hasWhatsapp: boolean;
  /** Texto con el que se abre el chat de WhatsApp (opcional). */
  whatsappMessage: string;
  email: string;
  socials: Socials;
};

export const EMPTY_PROFILE: BusinessProfile = {
  description: "",
  // Lo que había antes de existir el perfil: se atiende en un lugar y, si hay reuniones, también por enlace.
  modality: "ambas",
  address: "",
  reference: "",
  mapUrl: "",
  phone: "",
  hasWhatsapp: false,
  whatsappMessage: "",
  email: "",
  socials: {},
};

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Lo guardado (o nada) → un perfil completo y limpio. Un valor roto vuelve a su estado vacío, nunca lanza. */
export function normalizeProfile(raw: unknown): BusinessProfile {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const modality = (MODALITIES as readonly string[]).includes(r.modality as string) ? (r.modality as AttentionModality) : EMPTY_PROFILE.modality;
  const email = text(r.email, PROFILE_LIMITS.email);
  // Datos de antes (teléfono y WhatsApp por separado): el WhatsApp guardado pasa a ser el celular con la casilla marcada.
  const legacyWa = text(r.whatsapp, PROFILE_LIMITS.phone);
  const migrate = typeof r.hasWhatsapp !== "boolean" && !!legacyWa;
  const phone = migrate ? legacyWa : text(r.phone, PROFILE_LIMITS.phone);
  const hasWhatsapp = migrate ? true : r.hasWhatsapp === true && !!phone;
  return {
    description: text(r.description, PROFILE_LIMITS.description),
    modality,
    address: text(r.address, PROFILE_LIMITS.address),
    reference: text(r.reference, PROFILE_LIMITS.reference),
    mapUrl: normalizeUrl(text(r.mapUrl, PROFILE_LIMITS.url)) ?? "",
    phone,
    hasWhatsapp,
    whatsappMessage: hasWhatsapp ? text(r.whatsappMessage, PROFILE_LIMITS.whatsappMessage) : "",
    email: isEmail(email) ? email : "",
    socials: cleanSocials((r.socials as Record<string, unknown> | undefined) ?? null),
  };
}

const optionalText = (max: number) => z.string().trim().max(max, `Máximo ${max} caracteres.`).optional();

/** Lo que acepta el `PUT`: estricto (un campo desconocido es un error) y con mensajes en español. */
export const profilePutSchema = z
  .object({
    description: optionalText(PROFILE_LIMITS.description),
    modality: z.enum(MODALITIES).optional(),
    address: optionalText(PROFILE_LIMITS.address),
    reference: optionalText(PROFILE_LIMITS.reference),
    mapUrl: optionalText(PROFILE_LIMITS.url),
    phone: optionalText(PROFILE_LIMITS.phone),
    hasWhatsapp: z.boolean().optional(),
    whatsappMessage: optionalText(PROFILE_LIMITS.whatsappMessage),
    email: optionalText(PROFILE_LIMITS.email),
    socials: z.record(z.string(), z.string().trim().max(PROFILE_LIMITS.url)).optional(),
  })
  .strict();

export type ProfilePut = z.infer<typeof profilePutSchema>;

/** Primer problema de un campo con valor (vacío siempre vale), o `null`. */
export function profileIssue(input: ProfilePut): { field: string; message: string } | null {
  if (input.hasWhatsapp && !whatsappHref(input.phone)) {
    return { field: "phone", message: "Para WhatsApp, escribe el celular con código de país (8 a 15 dígitos)." };
  }
  if (input.email && !isEmail(input.email)) return { field: "email", message: "Escribe un correo válido." };
  if (input.mapUrl && !normalizeUrl(input.mapUrl)) return { field: "mapUrl", message: "El enlace de Google Maps debe empezar por https://." };
  for (const [k, v] of Object.entries(input.socials ?? {})) {
    if (!(k in SOCIAL_KEYS)) return { field: "socials", message: `Canal desconocido: ${k}.` };
    if (v && !normalizeUrl(v)) return { field: `socials.${k}`, message: `${SOCIAL_KEYS[k as SocialKey]}: escribe un enlace válido (https://…).` };
  }
  return null;
}

/**
 * Lo que el Perfil aporta como valor inicial a la Página de negocio (y a un evento nuevo). Es la MISMA regla que usa la
 * lectura pública para completar lo vacío: así lo que se ve prellenado en el editor es lo que de todos modos se mostraría.
 */
export type ProfileDefaults = {
  about: string;
  address: string;
  mapUrl: string;
  phone: string;
  whatsapp: string;
  email: string;
  socials: Socials;
};

export function profileDefaults(p: BusinessProfile): ProfileDefaults {
  const inPerson = p.modality !== "virtual";
  return {
    about: p.description,
    address: inPerson ? [p.address, p.reference].filter(Boolean).join(". ") : "",
    mapUrl: inPerson ? p.mapUrl : "",
    phone: p.phone,
    whatsapp: p.hasWhatsapp ? p.phone : "",
    email: p.email,
    socials: p.socials,
  };
}

/**
 * Al guardar un campo prellenado desde el Perfil: si no se tocó (igual al del Perfil) se guarda VACÍO, para que la página
 * siga el Perfil si éste cambia; si se editó, se guarda lo escrito (solo en la página: el Perfil no se modifica).
 */
export function overrideOrNull(value: string, fallback: string): string | null {
  const v = value.trim();
  return v === "" || v === fallback.trim() ? null : v;
}

/** ¿El negocio atiende a quien va al lugar? (por defecto sí, salvo que sea solo virtual). */
export const attendsInPerson = (m: AttentionModality): boolean => m !== "virtual";
/** ¿Hace reuniones por enlace (Meet, Zoom, sala fija)? (por defecto sí, salvo que sea solo presencial). */
export const attendsOnline = (m: AttentionModality): boolean => m !== "presencial";
