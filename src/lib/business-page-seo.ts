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
};

/**
 * Datos estructurados `LocalBusiness` (schema.org). Solo lo que existe: sin dirección no hay `address`, sin reseñas no
 * hay `aggregateRating`. El resumen para IA va como `description`.
 */
export function buildJsonLd(i: JsonLdInput): Record<string, unknown> {
  const ld: Record<string, unknown> = { "@context": "https://schema.org", "@type": "LocalBusiness", name: i.name };
  const description = i.seo.summary ?? i.seo.description;
  if (description) ld.description = description;
  if (i.url) ld.url = i.url;
  if (i.seo.image) ld.image = i.seo.image;
  if (i.phone) ld.telephone = i.phone;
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
