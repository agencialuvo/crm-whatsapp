/**
 * Página de negocio — SEO y compartir. Reglas puras (sin React ni base): qué se guarda, qué valor tiene cada campo
 * cuando el negocio no escribió nada (se hereda de lo real de la página, nunca se inventa) y el JSON-LD que leen los
 * buscadores y las IA.
 */
import { z } from "zod";

export const SEO_LIMITS = {
  /** Más de ~60 caracteres se corta en Google; se permite un margen. */
  title: 70,
  description: 200,
  summary: 600,
  keywords: 8,
  keywordLength: 40,
} as const;

const optionalText = (max: number) =>
  z
    .union([z.string().trim().max(max, `Máximo ${max} caracteres.`), z.null()])
    .transform((v) => (v === null || v === "" ? null : v.replace(/\s+/g, " ")));

/** Lo que se guarda desde el editor (todo opcional: lo ausente conserva lo que había, `null` o vacío lo borra). */
export const seoPatchSchema = z
  .object({
    title: optionalText(SEO_LIMITS.title),
    description: optionalText(SEO_LIMITS.description),
    summary: optionalText(SEO_LIMITS.summary),
    keywords: z
      .array(z.string().trim().min(1).max(SEO_LIMITS.keywordLength))
      .max(SEO_LIMITS.keywords, `Máximo ${SEO_LIMITS.keywords} palabras clave.`)
      .transform(dedupeKeywords),
    imageMediaId: z.union([z.string().min(1).max(64), z.null()]),
  })
  .partial()
  .strict();
export type SeoPatch = z.infer<typeof seoPatchSchema>;

export type SeoSettings = {
  title: string | null;
  description: string | null;
  summary: string | null;
  keywords: string[];
  imageMediaId: string | null;
};

export const EMPTY_SEO: SeoSettings = { title: null, description: null, summary: null, keywords: [], imageMediaId: null };

export function dedupeKeywords(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of list) {
    const t = k.replace(/\s+/g, " ").trim();
    const key = t.toLowerCase();
    if (!t || seen.has(key)) continue;
    seen.add(key);
    out.push(t.slice(0, SEO_LIMITS.keywordLength));
  }
  return out.slice(0, SEO_LIMITS.keywords);
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

/** Lee lo guardado con tolerancia: algo corrupto o de otra versión nunca rompe la página. */
export function normalizeSeo(raw: unknown): SeoSettings {
  if (typeof raw !== "object" || raw === null) return { ...EMPTY_SEO };
  const r = raw as Record<string, unknown>;
  return {
    title: str(r.title, SEO_LIMITS.title),
    description: str(r.description, SEO_LIMITS.description),
    summary: str(r.summary, SEO_LIMITS.summary),
    keywords: Array.isArray(r.keywords) ? dedupeKeywords(r.keywords.filter((k): k is string => typeof k === "string")) : [],
    imageMediaId: typeof r.imageMediaId === "string" && r.imageMediaId.length <= 64 && r.imageMediaId ? r.imageMediaId : null,
  };
}

/** Mezcla un parche parcial sobre lo guardado (un campo ausente conserva; vacío o `null` borra). */
export function mergeSeo(current: SeoSettings, patch: SeoPatch): SeoSettings {
  return normalizeSeo({ ...current, ...patch });
}

/** Lo real de la página con lo que se rellena lo que el negocio no escribió. */
export type SeoBase = { name: string; tagline: string | null; about: string | null; image: string | null };

export type ResolvedSeo = { title: string; description: string | null; image: string | null; keywords: string[]; summary: string | null };

/** Recorta en el límite de una palabra con «…». */
export function shortText(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.5 ? cut.slice(0, at) : cut).replace(/[\s.,;:—-]+$/, "")}…`;
}

/**
 * El valor efectivo de cada campo: lo que escribió el negocio y, si no, lo que ya tiene la página. Sin datos no se
 * inventa nada: la descripción puede quedar vacía. `seoImage` es la URL de la imagen elegida (ya validada), si la hay.
 */
export function resolveSeo(seo: SeoSettings, base: SeoBase, seoImage: string | null): ResolvedSeo {
  const title = seo.title ?? shortText(base.tagline ? `${base.name} — ${base.tagline}` : base.name, SEO_LIMITS.title);
  const description =
    seo.description ?? (seo.summary ? shortText(seo.summary, SEO_LIMITS.description) : null) ?? (base.about ? shortText(base.about, 160) : null) ?? base.tagline;
  return { title, description, image: seoImage ?? base.image, keywords: seo.keywords, summary: seo.summary };
}

/** Longitud de un campo frente a lo recomendado. */
export type LengthTone = "empty" | "short" | "good" | "long";
export function lengthTone(length: number, min: number, goodMax: number): LengthTone {
  if (length === 0) return "empty";
  if (length < min) return "short";
  return length <= goodMax ? "good" : "long";
}

/** Rutas relativas (`/api/medios/…`) → absolutas con la dirección pública del sistema, si se conoce. */
export function absoluteUrl(base: string | null | undefined, path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  if (!base) return null;
  try {
    return new URL(path, base).toString();
  } catch {
    return null;
  }
}

/** Lo mínimo de la página pública que alimenta los datos estructurados (solo datos reales y públicos). */
export type JsonLdInput = {
  name: string;
  url: string | null;
  seo: ResolvedSeo;
  address: string | null;
  phone: string | null;
  sameAs: string[];
  services: { name: string; description: string | null }[];
  /** Reseñas REALES (nunca inventadas): habilitan `aggregateRating`. */
  reviews?: { average: number; count: number } | null;
  logo?: string | null;
  /** Más fotos reales del negocio (absolutas): Google prefiere varias proporciones. */
  images?: string[];
  email?: string | null;
  /** Dirección absoluta donde se reserva en línea: habilita `ReserveAction`. */
  bookingUrl?: string | null;
};

/**
 * Datos estructurados `LocalBusiness` (schema.org). Solo lo que existe: sin dirección no hay `address`, sin reseñas no
 * hay `aggregateRating`. El resumen para IA va como `description`.
 */
export function buildJsonLd(i: JsonLdInput): Record<string, unknown> {
  const ld: Record<string, unknown> = { "@context": "https://schema.org", "@type": "LocalBusiness", name: i.name, inLanguage: "es" };
  const description = i.seo.summary ?? i.seo.description;
  if (description) ld.description = description;
  if (i.url) {
    ld.url = i.url;
    // Identidad estable de la entidad: otras marcas de datos (y las IA) pueden referirse a ella.
    ld["@id"] = `${i.url}#negocio`;
  }
  const images = [...new Set([i.seo.image, ...(i.images ?? [])].filter((u): u is string => !!u))].slice(0, 6);
  if (images.length === 1) ld.image = images[0];
  else if (images.length > 1) ld.image = images;
  if (i.logo) ld.logo = i.logo;
  if (i.phone) ld.telephone = i.phone;
  if (i.email) ld.email = i.email;
  if (i.reviews && i.reviews.count > 0 && i.reviews.average >= 1 && i.reviews.average <= 5) {
    ld.aggregateRating = { "@type": "AggregateRating", ratingValue: i.reviews.average, reviewCount: i.reviews.count, bestRating: 5, worstRating: 1 };
  }
  if (i.bookingUrl) {
    ld.potentialAction = { "@type": "ReserveAction", target: { "@type": "EntryPoint", urlTemplate: i.bookingUrl, actionPlatform: ["http://schema.org/DesktopWebPlatform", "http://schema.org/MobileWebPlatform"] }, result: { "@type": "Reservation", name: "Reserva de cita" } };
  }
  if (i.address) ld.address = { "@type": "PostalAddress", streetAddress: i.address };
  if (i.seo.keywords.length) ld.keywords = i.seo.keywords.join(", ");
  if (i.sameAs.length) ld.sameAs = i.sameAs;
  if (i.services.length) {
    ld.hasOfferCatalog = {
      "@type": "OfferCatalog",
      name: "Servicios",
      itemListElement: i.services.slice(0, 30).map((s) => ({
        "@type": "Offer",
        itemOffered: { "@type": "Service", name: s.name, ...(s.description ? { description: shortText(s.description, 200) } : {}) },
      })),
    };
  }
  return ld;
}

/** JSON para incrustar en `<script type="application/ld+json">`: nunca puede cerrar la etiqueta. */
export const jsonLdScript = (ld: Record<string, unknown>): string =>
  JSON.stringify(ld).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/* ------------------- pulido de la sugerencia de la IA (determinista) ------------------- */

/** Largo que Google muestra completo en el título (~60); el límite duro de guardado sigue siendo `SEO_LIMITS.title`. */
const TITLE_IDEAL = 60;

const fold = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * Reglas SEO que NO se dejan al modelo: el título lleva el nombre de la marca (al final si no estaba, para que lo
 * principal vaya primero), la descripción no queda sin cierre ni en mayúsculas gritadas y las palabras clave no repiten
 * el nombre del negocio ni son una sola palabra genérica repetida en las demás.
 */
export function polishSuggestion(
  s: { title: string; description: string; summary: string; keywords: string[] },
  businessName: string
): { title: string; description: string; summary: string; keywords: string[] } {
  const name = businessName.replace(/\s+/g, " ").trim();
  let title = s.title.replace(/\s+/g, " ").trim();
  if (name && !fold(title).includes(fold(name))) {
    const suffix = ` | ${name}`;
    title = title.length + suffix.length <= TITLE_IDEAL ? `${title}${suffix}` : `${shortText(title, Math.max(20, TITLE_IDEAL - suffix.length))}${suffix}`;
  }
  // «Ofrecemos… ¡¡¡LLAME YA!!!» no ayuda ni a la persona ni al buscador.
  const calm = (t: string) => (t.length > 20 && t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t).replace(/([!?¡¿])\1+/g, "$1");
  const brand = fold(name);
  const keywords = dedupeKeywords(
    s.keywords
      .map((k) => k.replace(/^[-•\s]+/, "").trim())
      .filter((k) => k.length >= 3 && fold(k) !== brand)
  );
  return {
    title: shortText(title, SEO_LIMITS.title),
    description: shortText(calm(s.description.replace(/\s+/g, " ").trim()), SEO_LIMITS.description),
    summary: shortText(calm(s.summary.replace(/\s+/g, " ").trim()), SEO_LIMITS.summary),
    keywords,
  };
}
