/**
 * Página de negocio (Etapa 1) — el escaparate público de la organización, alimentado con lo que Lía ya sabe de ella.
 *
 * Reglas puras (sin React ni base) para que una prueba afirme las decisiones sin dibujar nada: qué se valida al
 * guardar, qué bloques se muestran (solo los que tienen datos y no están ocultos), cómo se arman los enlaces de
 * contacto y cómo se resume el horario en 12 h.
 */
import { z } from "zod";
import { AMENITY_OPTIONS, HEALTH_OPTIONS, checklistIssue, type ChecklistItem } from "@/lib/business-page-catalog";
import { seoPatchSchema } from "@/lib/business-page-seo";
import { WEEKDAY_LABEL } from "@/lib/event-hours";
import { isValidSlug } from "@/lib/event-types";
import { hhmmTo12h, WEEKDAYS, type Interval, type WeekdayKey } from "@/lib/time/slots";

export const PAGE_LIMITS = {
  slug: { min: 3, max: 60 },
  tagline: 140,
  about: 2000,
  policies: 2000,
  address: 200,
  /** Galería única: hasta 12 imágenes en el orden que elige el negocio; una se marca «Principal». */
  covers: 12,
  /** Nombre propio de la página (opcional). */
  pageName: 80,
  items: 50,
  staff: 24,
} as const;

/** Los bloques de la página. Cada uno se puede ocultar y, aun sin ocultarlo, desaparece si no tiene datos. */
export const PAGE_BLOCKS = {
  gallery: "Galería",
  services: "Servicios",
  events: "Eventos reservables",
  location: "Ubicación",
  about: "Sobre nosotros",
  team: "Equipo",
  hours: "Horarios de apertura",
  contact: "Contacto",
  policies: "Información adicional y políticas",
  // Etapa 2 — bloques opcionales avanzados
  health: "Normas de salud y seguridad",
  amenities: "Comodidades del local",
  reviews: "Reseñas",
} as const;
export type PageBlock = keyof typeof PAGE_BLOCKS;
export const PAGE_BLOCK_IDS = Object.keys(PAGE_BLOCKS) as PageBlock[];

/**
 * Bloques ocultos que se guardaron con versiones anteriores: `catalog` (un solo bloque de servicios y eventos) ahora son
 * dos, y `works` (galería de trabajos) ya no existe. Lo desconocido se descarta, así una configuración vieja nunca rompe.
 */
export function normalizeHiddenBlocks(raw: readonly string[] | null | undefined): PageBlock[] {
  const out = new Set<PageBlock>();
  for (const b of raw ?? []) {
    if (b === "catalog") {
      out.add("services");
      out.add("events");
    } else if ((PAGE_BLOCK_IDS as string[]).includes(b)) out.add(b as PageBlock);
  }
  return [...out];
}

export const SOCIAL_KEYS = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube: "YouTube",
  telegram: "Telegram",
  x: "X (Twitter)",
  linkedin: "LinkedIn",
  website: "Sitio web",
} as const;
export type SocialKey = keyof typeof SOCIAL_KEYS;
export type Socials = Partial<Record<SocialKey, string>>;

/** La ruta pública de la página. */
export const businessPagePath = (slug: string): string => `/negocio/${slug}`;

/** Datos propios de la página que se guardan junto a la organización (sin columna nueva). */
/** Qué hace el botón de un servicio: reservar en línea o abrir WhatsApp con el servicio ya escrito. */
export type ServiceAction = "book" | "whatsapp";
export const SERVICE_ACTIONS: readonly ServiceAction[] = ["book", "whatsapp"];
/** Regla general de la página: cada servicio manda, o todos igual. */
export type ActionMode = "per_service" | "all_book" | "all_whatsapp";
export const ACTION_MODES: readonly ActionMode[] = ["per_service", "all_book", "all_whatsapp"];

export type PageExtra = {
  pageName: string | null;
  primaryMediaId: string | null;
  /** Regla general de los botones de servicio. */
  actionMode: ActionMode;
  /** Ajustes puntuales de esta página por servicio (id → acción). Sin entrada = «Usar ajuste del servicio». */
  itemActions: Record<string, ServiceAction>;
};

const isAction = (v: unknown): v is ServiceAction => v === "book" || v === "whatsapp";

/** `{ id: "book" | "whatsapp" }` limpio: descarta ids y valores inválidos y acota el tamaño. */
export function normalizeActionMap(raw: unknown, max = 500): Record<string, ServiceAction> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, ServiceAction> = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= max) break;
    if (id && id.length <= 64 && isAction(v)) out[id] = v;
  }
  return out;
}

export function normalizeExtra(raw: unknown): PageExtra {
  const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const name = typeof r.pageName === "string" ? r.pageName.replace(/\s+/g, " ").trim().slice(0, PAGE_LIMITS.pageName) : "";
  const primary = typeof r.primaryMediaId === "string" && r.primaryMediaId && r.primaryMediaId.length <= 64 ? r.primaryMediaId : null;
  const actionMode = ACTION_MODES.find((m) => m === r.actionMode) ?? "per_service";
  return { pageName: name || null, primaryMediaId: primary, actionMode, itemActions: normalizeActionMap(r.itemActions) };
}

/**
 * La acción final de un servicio. Con «Todos a agendar» / «Todos a WhatsApp» manda la página; con «Según cada
 * servicio», el ajuste puntual de la página si lo hay y, si no, la modalidad del servicio (sin valor = agendar).
 */
export function resolveServiceAction(mode: ActionMode, serviceAction: ServiceAction | null | undefined, override: ServiceAction | null | undefined): ServiceAction {
  if (mode === "all_book") return "book";
  if (mode === "all_whatsapp") return "whatsapp";
  return override ?? serviceAction ?? "book";
}

/** Mensaje prellenado del botón de WhatsApp de un servicio. */
export const serviceWhatsappMessage = (serviceName: string): string => `Hola, me interesa el servicio ${serviceName.trim()}`;

/** Enlace de WhatsApp de un servicio a partir del enlace base del negocio (`wa.me/<número>`); `null` sin número válido. */
export function serviceWhatsappHref(baseHref: string | null | undefined, serviceName: string): string | null {
  const base = (baseHref ?? "").split("?")[0] ?? "";
  if (!/^https:\/\/wa\.me\/\d{8,15}$/.test(base)) return null;
  return `${base}?text=${encodeURIComponent(serviceWhatsappMessage(serviceName))}`;
}

/** La imagen principal efectiva: la marcada si sigue en la galería; si no, la primera; sin imágenes, `null`. */
export function effectivePrimary(ids: readonly string[], primary: string | null | undefined): string | null {
  return primary && ids.includes(primary) ? primary : (ids[0] ?? null);
}

/** Para pintar: la principal va primero y el resto conserva su orden. NO se usa para guardar (el orden guardado no cambia). */
export function primaryFirst<T>(items: readonly T[], idOf: (item: T) => string, primary: string | null | undefined): T[] {
  const main = effectivePrimary(items.map(idOf), primary);
  const first = items.find((i) => idOf(i) === main);
  return first ? [first, ...items.filter((i) => i !== first)] : [...items];
}

/** `http(s)://…` válido o `null`. Acepta «mi-sitio.com» (le antepone https) y rechaza `javascript:`, `data:` y similares. */
export function normalizeUrl(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  if (!text || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!u.hostname.includes(".")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Solo los canales con un enlace válido; el resto no existe. */
export function cleanSocials(input: Record<string, unknown> | null | undefined): Socials {
  const out: Socials = {};
  for (const key of Object.keys(SOCIAL_KEYS) as SocialKey[]) {
    const v = input?.[key];
    const url = typeof v === "string" ? normalizeUrl(v) : null;
    if (url) out[key] = url;
  }
  return out;
}

const digits = (s: string) => s.replace(/\D+/g, "");

/** `tel:` para un teléfono con 6 a 15 dígitos; si no se puede marcar, `null`. */
export function telHref(phone: string | null | undefined): string | null {
  const d = digits(phone ?? "");
  if (d.length < 6 || d.length > 15) return null;
  return `tel:${(phone ?? "").trim().startsWith("+") ? "+" : ""}${d}`;
}

/** `https://wa.me/<dígitos>` para un número internacional (8 a 15 dígitos). */
export function whatsappHref(phone: string | null | undefined, message?: string | null): string | null {
  const d = digits(phone ?? "");
  if (d.length < 8 || d.length > 15) return null;
  const text = (message ?? "").trim();
  return text ? `https://wa.me/${d}?text=${encodeURIComponent(text)}` : `https://wa.me/${d}`;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (s: string): boolean => s.length <= 120 && EMAIL_RE.test(s);

/** El enlace del mapa: el que escribió el negocio o, si solo dio la dirección, una búsqueda en Google Maps. */
export function mapHref(mapUrl: string | null | undefined, address: string | null | undefined): string | null {
  const own = normalizeUrl(mapUrl);
  if (own) return own;
  const text = (address ?? "").trim();
  return text ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}` : null;
}

/* ------------------------------------------------------------ Validación de lo que se guarda */

const text = (max: number) =>
  z
    .union([z.string().trim().max(max, `Máximo ${max} caracteres.`), z.null()])
    .transform((v) => (v === null || v === "" ? null : v));

const checklistSchema = z.object({ keys: z.array(z.string().max(40)).max(40), custom: z.array(z.string().max(300)).max(40) }).strict();

const idList = (max: number, label: string) =>
  z
    .array(z.string().min(1).max(64))
    .max(max, `${label}: máximo ${max}.`)
    .transform((a) => [...new Set(a)]);

export const businessPagePatchSchema = z
  .object({
    slug: z.string().trim().toLowerCase(),
    status: z.enum(["active", "paused"]),
    tagline: text(PAGE_LIMITS.tagline),
    /** Nombre propio de la página; vacío = se usa el de la marca. */
    pageName: text(PAGE_LIMITS.pageName),
    /** La imagen «Principal» de la galería (no cambia el orden); `null` = la primera. */
    primaryMediaId: z.union([z.string().min(1).max(64), z.null()]),
    /** Regla general de los botones de servicio y los ajustes puntuales de esta página (id → acción). */
    actionMode: z.enum(["per_service", "all_book", "all_whatsapp"]),
    itemActions: z.record(z.string().min(1).max(64), z.enum(["book", "whatsapp"])).refine((o) => Object.keys(o).length <= 500, "Demasiados ajustes"),
    coverMediaIds: idList(PAGE_LIMITS.covers, "Imágenes de la galería"),
    itemIds: idList(PAGE_LIMITS.items, "Eventos"),
    staffIds: idList(PAGE_LIMITS.staff, "Equipo"),
    aboutText: text(PAGE_LIMITS.about),
    policiesText: text(PAGE_LIMITS.policies),
    addressText: text(PAGE_LIMITS.address),
    mapUrl: text(500),
    phone: text(30),
    whatsapp: text(30),
    email: text(120),
    socials: z.record(z.string(), z.union([z.string().max(300), z.null()])),
    healthRules: checklistSchema,
    amenities: checklistSchema,
    /** SEO y compartir (se guarda con el Perfil del negocio, en `organization.metadata`). */
    seo: seoPatchSchema,
    hiddenBlocks: z
      .array(z.string().max(40))
      .max(40)
      // Un bloque desconocido se rechaza; los dos de versiones anteriores (`catalog`, `works`) se aceptan y se traducen.
      .refine((a) => a.every((b) => b === "catalog" || b === "works" || (PAGE_BLOCK_IDS as string[]).includes(b)), "Bloque desconocido.")
      .transform((a) => normalizeHiddenBlocks(a)),
  })
  .partial()
  .strict();

export type BusinessPagePatch = z.infer<typeof businessPagePatchSchema>;

/** Problema de un campo ya normalizado (devuelve `{field, message}` o `null`). Compartido por cliente y servidor. */
export function pageFieldIssue(p: BusinessPagePatch): { field: string; message: string } | null {
  if (p.slug !== undefined && (p.slug.length < PAGE_LIMITS.slug.min || p.slug.length > PAGE_LIMITS.slug.max || !isValidSlug(p.slug))) {
    return { field: "slug", message: `La dirección usa solo letras, números y guiones (${PAGE_LIMITS.slug.min} a ${PAGE_LIMITS.slug.max}) y no puede ser una palabra reservada.` };
  }
  if (p.mapUrl && !normalizeUrl(p.mapUrl)) return { field: "mapUrl", message: "El enlace del mapa debe empezar con https://." };
  if (p.email && !isEmail(p.email)) return { field: "email", message: "Ese correo no parece válido." };
  if (p.phone && !telHref(p.phone)) return { field: "phone", message: "El teléfono debe tener entre 6 y 15 dígitos." };
  if (p.whatsapp && !whatsappHref(p.whatsapp)) return { field: "whatsapp", message: "El WhatsApp debe incluir el código de país (8 a 15 dígitos)." };
  if (p.healthRules) {
    const m = checklistIssue(p.healthRules, HEALTH_OPTIONS, "Normas");
    if (m) return { field: "healthRules", message: m };
  }
  if (p.amenities) {
    const m = checklistIssue(p.amenities, AMENITY_OPTIONS, "Comodidades");
    if (m) return { field: "amenities", message: m };
  }
  if (p.socials) {
    for (const [k, v] of Object.entries(p.socials)) {
      if (!(k in SOCIAL_KEYS)) return { field: "socials", message: `Canal desconocido: ${k}.` };
      if (v && !normalizeUrl(v)) return { field: `socials.${k}`, message: `${SOCIAL_KEYS[k as SocialKey]}: escribe un enlace válido (https://…).` };
    }
  }
  return null;
}

/* ------------------------------------------------------------ Lo que ve el público */

export type PublicPageItem = {
  slug: string;
  name: string;
  description: string | null;
  color: string | null;
  durationMinutes: number;
  modalityLabel: string;
  /** `free` = sin cobro. */
  pricing: { mode: "free" | "deposit" | "full_payment"; priceCents: number; currency: string };
  /** Quién lo atiende (solo con asignación fija). */
  staffName: string | null;
  /** Ruta pública del flujo de reserva ya existente. */
  href: string;
};

/**
 * El mapa incrustado (vista previa sin llave de API): solo con una dirección escrita. Sin dirección no hay mapa
 * visible y la página conserva el enlace «Ver en el mapa» (o nada). Es siempre `https://www.google.com/maps`.
 */
export function mapEmbedHref(address: string | null | undefined): string | null {
  const text = (address ?? "").trim();
  return text ? `https://www.google.com/maps?q=${encodeURIComponent(text)}&output=embed` : null;
}

/** Un servicio del catálogo del negocio (informativo): solo lo que es público, sin ids ni comisiones. */
export type PublicPageService = {
  name: string;
  /** Lo que hace su botón: reservar en línea o abrir WhatsApp (ya resuelto con la regla de la página). */
  action: ServiceAction;
  description: string | null;
  /** `null` = el servicio no tiene duración definida. */
  durationMinutes: number | null;
  /** Ya formateado («S/ 25.00» o «Precio a consultar»). */
  priceText: string;
  /** Categoría con la que el negocio lo agrupa; `null` = sin categoría. */
  category: string | null;
  /** Entre los más reservados (con reservas recientes): sale también en «Servicios más populares». */
  popular: boolean;
  /** Si el negocio ofrece un evento reservable para este servicio, su ruta de reserva. */
  href: string | null;
  /** Quiénes lo dan: SOLO las personas elegidas para ese servicio (sin elegidas = vacío; nunca se rellena con el equipo). */
  staff: PublicPageStaff[];
  /** Imágenes PROPIAS del servicio (portada y galería, listas y de este negocio), en orden. Sin imágenes = `[]`: no se pinta nada. */
  images: string[];
};

/** Cuánto atrás se mira para saber qué servicio es «popular» (reservas vigentes de los últimos N días). */
export const POPULARITY_DAYS = 180;

/**
 * Orden de la lista de servicios: primero los más reservados; a igualdad (o sin reservas) por nombre. `counts` es
 * cuántas reservas tuvo cada servicio. Devuelve también si el orden es realmente por popularidad (alguno tiene reservas):
 * si nadie tiene, la lista es alfabética y no se llama «más populares».
 */
export function rankByPopularity<T extends { id: string; name: string }>(
  items: readonly T[],
  counts: ReadonlyMap<string, number>
): { items: T[]; byPopularity: boolean } {
  const n = (id: string) => counts.get(id) ?? 0;
  const sorted = [...items].sort((a, b) => n(b.id) - n(a.id) || a.name.localeCompare(b.name, "es"));
  return { items: sorted, byPopularity: sorted.some((i) => n(i.id) > 0) };
}

/** Cuántos servicios entran en «Servicios más populares». */
export const POPULAR_MAX = 5;

/** Un grupo de la lista de servicios: «Servicios más populares» o una categoría. */
export type ServiceGroup = { key: string; title: string; kind: "popular" | "category"; services: PublicPageService[] };

/** ¿Algún servicio tiene categoría? Si no, la lista es plana (sin grupos). */
export const hasServiceCategories = (services: readonly PublicPageService[]): boolean => services.some((s) => !!s.category?.trim());

const OTHER_GROUP = "Otros servicios";

/**
 * Agrupa los servicios (ya ordenados por popularidad): primero «Servicios más populares» (los marcados `popular`, que
 * también salen en su categoría), luego una categoría por nombre (sin distinguir mayúsculas ni tildes) y al final
 * «Otros servicios» con los que no tienen. Un grupo sin servicios no existe.
 */
export function groupServices(services: readonly PublicPageService[]): ServiceGroup[] {
  const groups: ServiceGroup[] = [];
  const popular = services.filter((s) => s.popular);
  if (popular.length > 0) groups.push({ key: "popular", title: "Servicios más populares", kind: "popular", services: popular });
  const byCategory = new Map<string, ServiceGroup>();
  const others: PublicPageService[] = [];
  for (const s of services) {
    const title = s.category?.replace(/\s+/g, " ").trim();
    if (!title) {
      others.push(s);
      continue;
    }
    const key = `cat:${foldText(title)}`;
    const g = byCategory.get(key) ?? { key, title, kind: "category" as const, services: [] };
    g.services.push(s);
    byCategory.set(key, g);
  }
  groups.push(...[...byCategory.values()].sort((a, b) => a.title.localeCompare(b.title, "es")));
  if (others.length > 0) groups.push({ key: "others", title: OTHER_GROUP, kind: "category", services: others });
  return groups;
}

/** Duración corta para la lista: «30 min», «1 h», «1 h 30 min». */
export function durationLabel(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}

export type PublicPageStaff = { name: string; photoUrl: string | null };

export type PublicBusinessPage = {
  slug: string;
  name: string;
  tagline: string | null;
  /** URLs de la biblioteca de Medios (nunca ids). */
  gallery: string[];
  items: PublicPageItem[];
  /** Servicios activos del catálogo del negocio (informativos; con «Reservar» si tienen un evento). */
  services: PublicPageService[];
  /** `true` = la lista va ordenada por reservas y el bloque se titula «Servicios más populares». */
  servicesByPopularity: boolean;
  /** Logo propio del negocio (ruta pública por dirección de la página); `null` = no tiene: se dibuja la inicial. */
  logoUrl: string | null;
  addressText: string | null;
  mapHref: string | null;
  /** Mapa visible incrustado (null = sin dirección: solo el enlace). */
  mapEmbedUrl: string | null;
  aboutText: string | null;
  team: PublicPageStaff[];
  hours: { day: string; text: string }[] | null;
  contact: { phoneHref: string | null; phone: string | null; whatsappHref: string | null; email: string | null; socials: { key: SocialKey; label: string; url: string }[] };
  policiesText: string | null;
  /** Etapa 2 */
  health: ChecklistItem[];
  amenities: ChecklistItem[];
  /** `null` = no hay reseñas reales: el bloque no existe. Nunca se inventan. */
  reviews: PublicReviews | null;
};

export type PublicReview = { author: string; rating: number; text: string | null; date: string | null };
export type PublicReviews = {
  average: number;
  count: number;
  /** Cuántas hay de 1 a 5 estrellas. */
  distribution: Record<1 | 2 | 3 | 4 | 5, number>;
  items: PublicReview[];
};

/**
 * Promedio, distribución y reseñas a mostrar a partir de reseñas REALES. Ignora las que no traen una puntuación entera
 * de 1 a 5; sin ninguna válida devuelve `null` (nada que mostrar, nunca un «0,0»).
 */
export function summarizeReviews(raw: readonly { author?: string | null; rating: number; text?: string | null; date?: string | null }[], showMax = 6): PublicReviews | null {
  const valid = raw.filter((r) => Number.isInteger(r.rating) && r.rating >= 1 && r.rating <= 5);
  if (valid.length === 0) return null;
  const distribution: PublicReviews["distribution"] = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const r of valid) distribution[r.rating as 1 | 2 | 3 | 4 | 5]++;
  const average = Math.round((valid.reduce((a, r) => a + r.rating, 0) / valid.length) * 10) / 10;
  const items = valid
    .filter((r) => r.text?.trim())
    .slice(0, showMax)
    .map((r) => ({ author: r.author?.trim() || "Cliente", rating: r.rating, text: r.text!.trim(), date: r.date ?? null }));
  return { average, count: valid.length, distribution, items };
}

/** Qué bloques se pintan: el negocio no lo ocultó Y hay algo que mostrar. Nada de huecos ni datos inventados. */
export function visibleBlocks(page: PublicBusinessPage, hidden: readonly PageBlock[] = []): Record<PageBlock, boolean> {
  const on = (b: PageBlock, hasData: boolean) => !hidden.includes(b) && hasData;
  const c = page.contact;
  return {
    gallery: on("gallery", page.gallery.length > 0),
    services: on("services", page.services.length > 0),
    events: on("events", page.items.length > 0),
    location: on("location", !!page.addressText || !!page.mapHref),
    about: on("about", !!page.aboutText),
    team: on("team", page.team.length > 0),
    hours: on("hours", !!page.hours),
    contact: on("contact", !!(c.phoneHref || c.whatsappHref || c.email || c.socials.length > 0)),
    policies: on("policies", !!page.policiesText),
    health: on("health", page.health.length > 0),
    amenities: on("amenities", page.amenities.length > 0),
    reviews: on("reviews", !!page.reviews && page.reviews.count > 0),
  };
}

/** Quita acentos y mayúsculas para el buscador del catálogo. */
export const foldText = (t: string): string => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function searchItems<T extends Pick<PublicPageItem, "name" | "description">>(items: readonly T[], query: string): T[] {
  const q = foldText(query.trim());
  if (!q) return [...items];
  return items.filter((i) => foldText(`${i.name} ${i.description ?? ""}`).includes(q));
}

const range12h = (iv: Interval) => `${hhmmTo12h(iv.start)} – ${hhmmTo12h(iv.end)}`;

/**
 * El horario semanal en 12 h, de lunes a domingo; los días sin franjas salen «Cerrado». `null` si el negocio no abre
 * ningún día (el bloque entero se oculta en vez de decir «cerrado todos los días»).
 */
export function hoursRows(weekly: Partial<Record<WeekdayKey, Interval[]>> | null | undefined): { day: string; text: string }[] | null {
  if (!weekly) return null;
  const rows = WEEKDAYS.map((d) => {
    const list = [...(weekly[d] ?? [])].sort((a, b) => a.start.localeCompare(b.start));
    return { day: WEEKDAY_LABEL[d], text: list.length ? list.map(range12h).join(" y ") : "Cerrado", open: list.length > 0 };
  });
  if (!rows.some((r) => r.open)) return null;
  return rows.map(({ day, text }) => ({ day, text }));
}
