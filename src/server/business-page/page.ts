import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import {
  businessPagePath,
  cleanSocials,
  hoursRows,
  normalizeHiddenBlocks,
  PAGE_LIMITS,
  POPULAR_MAX,
  POPULARITY_DAYS,
  rankByPopularity,
  mapHref,
  mapEmbedHref,
  normalizeExtra,
  effectivePrimary,
  primaryFirst,
  resolveServiceAction,
  type ActionMode,
  type ServiceAction,
  normalizeUrl,
  pageFieldIssue,
  SOCIAL_KEYS,
  telHref,
  whatsappHref,
  type BusinessPagePatch,
  type PageBlock,
  type PublicBusinessPage,
  type PublicReviews,
  type PublicPageItem,
  type PublicPageService,
  type SocialKey,
  type Socials,
} from "@/lib/business-page";
import { AMENITY_OPTIONS, HEALTH_OPTIONS, checklistItems, cleanChecklist, type Checklist } from "@/lib/business-page-catalog";
import { normalizeBranding, publicBusinessName } from "@/lib/branding";
import { mergeSeo, normalizeSeo, resolveSeo, type ResolvedSeo, type SeoBase, type SeoSettings } from "@/lib/business-page-seo";
import { priceLabel } from "@/lib/salon/format";
import { attendsInPerson, normalizeProfile, profileDefaults, type ProfileDefaults } from "@/lib/business-profile";
import { MODALITY_LABEL, implicitEventSlug, publicEventPath } from "@/lib/event-types";
import { eventProblem, ensureOrganizationSlug, notImplicit } from "@/server/agenda/event-types";
import { getSettings } from "@/server/agenda/settings";
import { getBusinessProfile, parseOrgMetadata, saveBusinessProfile } from "@/server/business-profile";
import { getPlanAccess } from "@/server/business/saas-guard";
import { loadServiceActions } from "@/server/business/service-action";
import { subscriptionInactive } from "@/server/saas/enforcement";

/**
 * Página de negocio (Etapa 1) — gestión desde Artefactos y lectura pública.
 *
 * La tabla solo guarda lo que el negocio ELIGE mostrar; el nombre, el horario, los precios y la duración se leen en vivo
 * de Lía al pintar, así que nunca quedan desactualizados. Todo por `scoped()`. La lectura pública solo devuelve datos
 * pensados para el público: sin ids internos, sin reglas privadas, sin teléfonos del equipo.
 */

export class BusinessPageError extends Error {
  constructor(
    public code: "slug_taken" | "invalid",
    message: string,
    public field?: string
  ) {
    super(message);
    this.name = "BusinessPageError";
  }
}

const mediaUrl = (id: string) => `/api/medios/${id}/archivo`;

/** La galería única: la portada y, si la página aún tenía la antigua «galería de trabajos», esas fotos a continuación. */
const galleryIds = (row: { coverMediaIds: string[]; workMediaIds: string[] } | null): string[] =>
  row ? [...new Set([...row.coverMediaIds, ...row.workMediaIds])].slice(0, PAGE_LIMITS.covers) : [];

const isUniqueViolation = (err: unknown): boolean => {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
};

/* ============================================================ Panel del negocio */

export type PagePanelItem = { id: string; name: string; status: "active" | "paused"; durationMinutes: number; problem: string | null };

export type BusinessPageView = {
  /** `false` = aún no se guardó nada: son los valores iniciales. */
  exists: boolean;
  slug: string;
  path: string;
  status: "active" | "paused";
  tagline: string | null;
  /** Nombre propio de la página; `null` = usa el de la marca. */
  pageName: string | null;
  cover: { id: string; url: string }[];
  /** La imagen «Principal» efectiva (la marcada o, si no, la primera); `null` = sin galería. */
  primaryMediaId: string | null;
  /** Regla general de los botones de servicio y ajustes puntuales de esta página (id → acción). */
  actionMode: ActionMode;
  itemActions: Record<string, ServiceAction>;
  itemIds: string[];
  staffIds: string[];
  aboutText: string | null;
  policiesText: string | null;
  addressText: string | null;
  mapUrl: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  socials: Socials;
  healthRules: Checklist;
  amenities: Checklist;
  hiddenBlocks: PageBlock[];
  /** SEO y compartir: lo escrito por el negocio y la URL de la imagen elegida (si sigue existiendo en Medios). */
  seo: SeoSettings & { imageUrl: string | null };
  /** Avisos para el panel (un evento elegido que ya no se puede reservar, etc.). */
  warnings: string[];
};

export type BusinessPageRefs = {
  /** Lo que el Perfil del negocio aporta a los campos de la página (para prellenarlos en el editor). */
  defaults: ProfileDefaults;
  events: PagePanelItem[];
  /** Servicios activos del catálogo (los que la página muestra en «Servicios»). */
  services: { id: string; name: string; /** Su modalidad propia (Servicios). */ action: ServiceAction }[];
  /** ¿El negocio tiene un WhatsApp público válido? Sin él, los botones «WhatsApp» no pueden abrir nada. */
  whatsappReady: boolean;
  /** ¿«Agendar» tiene a dónde llevar? Un evento reservable activo, un WhatsApp válido o un celular. */
  bookingReady: boolean;
  staff: { id: string; name: string; photoUrl: string | null }[];
  /** Lo real de la página con lo que se rellena el SEO que el negocio no escribió (para la vista previa). */
  seoBase: SeoBase;
  /** El nombre de la marca (el respaldo cuando la página no tiene nombre propio). */
  brandName: string;
};

type PageRow = typeof schema.businessPage.$inferSelect;

async function loadRefs(organizationId: string): Promise<{ refs: Omit<BusinessPageRefs, "seoBase" | "brandName">; problems: Map<string, string | null> }> {
  const db = getDb();
  const [events, services, staff, profile, serviceActions] = await Promise.all([
    db.select().from(schema.eventType).where(scoped(schema.eventType.organizationId, organizationId, notImplicit())).orderBy(asc(schema.eventType.name)),
    db
      .select({ id: schema.service.id, name: schema.service.name, active: schema.service.active, deletedAt: schema.service.deletedAt, isOther: schema.service.isOther })
      .from(schema.service)
      .where(scoped(schema.service.organizationId, organizationId))
      .orderBy(asc(schema.service.name)),
    db
      .select({ id: schema.staff.id, name: schema.staff.name, imageMediaId: schema.staff.imageMediaId })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.active, true)))
      .orderBy(asc(schema.staff.name)),
    getBusinessProfile(organizationId),
    loadServiceActions(organizationId),
  ]);
  const svc = new Map(services.map((s) => [s.id, s.deletedAt ? "archived" : s.active ? "ok" : "inactive"] as const));
  const problems = new Map(events.map((e) => [e.id, eventProblem(e, e.serviceId ? (svc.get(e.serviceId) ?? null) : null)]));
  return {
    problems,
    refs: {
      defaults: profileDefaults(profile),
      events: events.map((e) => ({ id: e.id, name: e.name, status: e.status, durationMinutes: e.durationMinutes, problem: problems.get(e.id) ?? null })),
      services: services.filter((s) => s.active && !s.deletedAt && !s.isOther).map((s) => ({ id: s.id, name: s.name, action: serviceActions[s.id] ?? ("book" as const) })),
      whatsappReady: !!whatsappHref(profile.hasWhatsapp ? profile.phone : null),
      bookingReady: events.some((e) => e.status === "active" && !problems.get(e.id)) || !!whatsappHref(profile.hasWhatsapp ? profile.phone : null) || !!telHref(profile.phone),
      staff: staff.map((s) => ({ id: s.id, name: s.name, photoUrl: s.imageMediaId ? mediaUrl(s.imageMediaId) : null })),
    },
  };
}

/** Las imágenes que de verdad existen (imagen lista de ESTA organización), en el orden pedido. */
async function resolveCovers(organizationId: string, ids: string[]): Promise<{ id: string; url: string }[]> {
  if (ids.length === 0) return [];
  const rows = await getDb()
    .select({ id: schema.mediaLibraryItem.id })
    .from(schema.mediaLibraryItem)
    .where(
      scoped(
        schema.mediaLibraryItem.organizationId,
        organizationId,
        inArray(schema.mediaLibraryItem.id, ids),
        eq(schema.mediaLibraryItem.kind, "image"),
        eq(schema.mediaLibraryItem.status, "ready")
      )
    );
  const ok = new Set(rows.map((r) => r.id));
  return ids.filter((id) => ok.has(id)).map((id) => ({ id, url: mediaUrl(id) }));
}

/** El SEO guardado vive en `organization.metadata.businessPageSeo` (junto al Perfil y la Marca): sin migración. */
const SEO_KEY = "businessPageSeo";
/** Nombre propio de la página e imagen principal: también en `metadata` (sin migración). */
const EXTRA_KEY = "businessPageExtra";

async function loadOrgSeo(organizationId: string): Promise<{ name: string; seo: SeoSettings; extra: ReturnType<typeof normalizeExtra>; branding: ReturnType<typeof normalizeBranding>; profileAbout: string }> {
  const [org] = await getDb()
    .select({ name: schema.organization.name, metadata: schema.organization.metadata })
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  const meta = parseOrgMetadata(org?.metadata ?? null);
  return {
    name: org?.name ?? "",
    seo: normalizeSeo(meta[SEO_KEY]),
    extra: normalizeExtra(meta[EXTRA_KEY]),
    branding: normalizeBranding((meta.branding as Parameters<typeof normalizeBranding>[0]) ?? null),
    profileAbout: normalizeProfile(meta.profile).description ?? "",
  };
}

/** Guarda el SEO en `metadata` conservando todo lo demás. */
async function writeOrgSeo(organizationId: string, patch: NonNullable<BusinessPagePatch["seo"]>): Promise<void> {
  const db = getDb();
  const [org] = await db.select({ metadata: schema.organization.metadata }).from(schema.organization).where(eq(schema.organization.id, organizationId)).limit(1);
  const meta = parseOrgMetadata(org?.metadata ?? null);
  meta[SEO_KEY] = mergeSeo(normalizeSeo(meta[SEO_KEY]), patch);
  await db.update(schema.organization).set({ metadata: JSON.stringify(meta) }).where(eq(schema.organization.id, organizationId));
}

/** Guarda el nombre propio y/o la imagen principal (lo ausente se conserva; `null` borra). */
type ExtraPatch = { pageName?: string | null; primaryMediaId?: string | null; actionMode?: ActionMode; itemActions?: Record<string, ServiceAction> };
async function writeOrgExtra(organizationId: string, patch: ExtraPatch): Promise<void> {
  const db = getDb();
  const [org] = await db.select({ metadata: schema.organization.metadata }).from(schema.organization).where(eq(schema.organization.id, organizationId)).limit(1);
  const meta = parseOrgMetadata(org?.metadata ?? null);
  meta[EXTRA_KEY] = normalizeExtra({ ...normalizeExtra(meta[EXTRA_KEY]), ...patch });
  await db.update(schema.organization).set({ metadata: JSON.stringify(meta) }).where(eq(schema.organization.id, organizationId));
}

async function clearOrgSeo(organizationId: string): Promise<void> {
  const db = getDb();
  const [org] = await db.select({ metadata: schema.organization.metadata }).from(schema.organization).where(eq(schema.organization.id, organizationId)).limit(1);
  const meta = parseOrgMetadata(org?.metadata ?? null);
  if (!(SEO_KEY in meta) && !(EXTRA_KEY in meta)) return;
  delete meta[SEO_KEY];
  delete meta[EXTRA_KEY];
  await db.update(schema.organization).set({ metadata: JSON.stringify(meta) }).where(eq(schema.organization.id, organizationId));
}

async function toView(organizationId: string, row: PageRow | null): Promise<{ view: BusinessPageView; refs: BusinessPageRefs }> {
  const [{ refs: baseRefs, problems }, defaultSlug, orgSeo] = await Promise.all([
    loadRefs(organizationId),
    row ? Promise.resolve("") : ensureOrganizationSlug(organizationId),
    loadOrgSeo(organizationId),
  ]);
  const slug = row?.slug ?? defaultSlug;
  const [cover, seoImages] = await Promise.all([
    resolveCovers(organizationId, galleryIds(row)),
    orgSeo.seo.imageMediaId ? resolveCovers(organizationId, [orgSeo.seo.imageMediaId]) : Promise.resolve([]),
  ]);
  const brandName = publicBusinessName(orgSeo.name, orgSeo.branding);
  const primaryId = effectivePrimary(cover.map((c) => c.id), orgSeo.extra.primaryMediaId);
  const refs: BusinessPageRefs = {
    ...baseRefs,
    brandName,
    seoBase: {
      name: orgSeo.extra.pageName ?? brandName,
      tagline: row?.tagline ?? null,
      about: row?.aboutText?.trim() || orgSeo.profileAbout || null,
      image: primaryFirst(cover, (c) => c.id, primaryId)[0]?.url ?? (orgSeo.branding.logo ? `/api/pagina-negocio/${slug}/logo?v=l${orgSeo.branding.logo.version}` : null),
    },
  };
  const known = new Map(refs.events.map((e) => [e.id, e]));
  const warnings: string[] = [];
  for (const id of row?.itemIds ?? []) {
    const e = known.get(id);
    if (!e) warnings.push("Un evento elegido ya no existe: no se muestra en la página.");
    else if (e.status !== "active") warnings.push(`«${e.name}» está en pausa: no aparece en la página hasta que lo actives.`);
    else if (problems.get(id)) warnings.push(`«${e.name}»: ${problems.get(id)}`);
  }
  const staffKnown = new Set(refs.staff.map((s) => s.id));
  if ((row?.staffIds ?? []).some((id) => !staffKnown.has(id))) warnings.push("Alguien del equipo elegido ya no está activo: no se muestra en la página.");
  if (row && galleryIds(row).length !== cover.length) warnings.push("Alguna imagen de la galería ya no existe en Medios: no se muestra.");
  return {
    refs,
    view: {
      exists: !!row,
      slug,
      path: businessPagePath(slug),
      status: row?.status ?? "paused",
      tagline: row?.tagline ?? null,
      pageName: orgSeo.extra.pageName,
      cover,
      primaryMediaId: primaryId,
      actionMode: orgSeo.extra.actionMode,
      itemActions: orgSeo.extra.itemActions,
      itemIds: row?.itemIds ?? [],
      staffIds: row?.staffIds ?? [],
      aboutText: row?.aboutText ?? null,
      policiesText: row?.policiesText ?? null,
      addressText: row?.addressText ?? null,
      mapUrl: row?.mapUrl ?? null,
      phone: row?.phone ?? null,
      whatsapp: row?.whatsapp ?? null,
      email: row?.email ?? null,
      socials: cleanSocials(row?.socials ?? {}),
      healthRules: cleanChecklist(row?.healthRules, HEALTH_OPTIONS),
      amenities: cleanChecklist(row?.amenities, AMENITY_OPTIONS),
      hiddenBlocks: normalizeHiddenBlocks(row?.hiddenBlocks),
      seo: { ...orgSeo.seo, imageUrl: seoImages[0]?.url ?? null },
      warnings,
    },
  };
}

async function findRow(organizationId: string): Promise<PageRow | null> {
  const [row] = await getDb().select().from(schema.businessPage).where(scoped(schema.businessPage.organizationId, organizationId)).limit(1);
  return row ?? null;
}

export async function getBusinessPage(organizationId: string): Promise<{ page: BusinessPageView; refs: BusinessPageRefs }> {
  const { view, refs } = await toView(organizationId, await findRow(organizationId));
  return { page: view, refs };
}

/** Cada id elegido debe existir en ESTA organización (y las imágenes ser imágenes listas); si no, 422 con el campo. */
async function assertRefs(organizationId: string, patch: BusinessPagePatch): Promise<void> {
  const db = getDb();
  if (patch.coverMediaIds?.length) {
    const ok = await resolveCovers(organizationId, patch.coverMediaIds);
    if (ok.length !== patch.coverMediaIds.length) {
      throw new BusinessPageError("invalid", "Alguna imagen de la galería no existe en tu biblioteca de Medios.", "coverMediaIds");
    }
  }
  if (patch.primaryMediaId) {
    const ok = await resolveCovers(organizationId, [patch.primaryMediaId]);
    if (ok.length !== 1) throw new BusinessPageError("invalid", "La imagen principal no existe en tu biblioteca de Medios.", "primaryMediaId");
  }
  if (patch.seo?.imageMediaId) {
    const ok = await resolveCovers(organizationId, [patch.seo.imageMediaId]);
    if (ok.length !== 1) throw new BusinessPageError("invalid", "La imagen para compartir no existe en tu biblioteca de Medios (debe ser una imagen lista).", "seo.imageMediaId");
  }
  if (patch.itemActions && Object.keys(patch.itemActions).length > 0) {
    const ids = Object.keys(patch.itemActions);
    const rows = await db.select({ id: schema.service.id }).from(schema.service).where(scoped(schema.service.organizationId, organizationId, inArray(schema.service.id, ids)));
    if (rows.length !== ids.length) throw new BusinessPageError("invalid", "Alguno de los servicios ajustados ya no existe.", "itemActions");
  }
  if (patch.itemIds?.length) {
    const rows = await db
      .select({ id: schema.eventType.id })
      .from(schema.eventType)
      .where(scoped(schema.eventType.organizationId, organizationId, inArray(schema.eventType.id, patch.itemIds)));
    if (rows.length !== patch.itemIds.length) throw new BusinessPageError("invalid", "Alguno de los eventos elegidos ya no existe.", "itemIds");
  }
  if (patch.staffIds?.length) {
    const rows = await db
      .select({ id: schema.staff.id })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, inArray(schema.staff.id, patch.staffIds), eq(schema.staff.active, true)));
    if (rows.length !== patch.staffIds.length) throw new BusinessPageError("invalid", "Alguien del equipo elegido ya no está activo.", "staffIds");
  }
}

export async function saveBusinessPage(organizationId: string, patch: BusinessPagePatch): Promise<{ page: BusinessPageView; refs: BusinessPageRefs }> {
  const issue = pageFieldIssue(patch);
  if (issue) throw new BusinessPageError("invalid", issue.message, issue.field);
  await assertRefs(organizationId, patch);

  const db = getDb();
  const values: Partial<typeof schema.businessPage.$inferInsert> = {};
  if (patch.slug !== undefined) values.slug = patch.slug;
  if (patch.status !== undefined) values.status = patch.status;
  if (patch.tagline !== undefined) values.tagline = patch.tagline;
  if (patch.coverMediaIds !== undefined) {
    values.coverMediaIds = patch.coverMediaIds;
    // La antigua «galería de trabajos» ya vive dentro de la galería única: no se conserva aparte.
    values.workMediaIds = [];
  }
  if (patch.itemIds !== undefined) values.itemIds = patch.itemIds;
  if (patch.staffIds !== undefined) values.staffIds = patch.staffIds;
  if (patch.aboutText !== undefined) values.aboutText = patch.aboutText;
  if (patch.policiesText !== undefined) values.policiesText = patch.policiesText;
  if (patch.addressText !== undefined) values.addressText = patch.addressText;
  if (patch.mapUrl !== undefined) values.mapUrl = patch.mapUrl ? normalizeUrl(patch.mapUrl) : null;
  if (patch.phone !== undefined) values.phone = patch.phone;
  if (patch.whatsapp !== undefined) values.whatsapp = patch.whatsapp;
  if (patch.email !== undefined) values.email = patch.email;
  // Las redes son las del Perfil del negocio (una sola fuente): lo que se escribe aquí se guarda ALLÍ y la página no
  // conserva copia propia. El Perfil reemplaza solo `socials`; el resto de sus campos no se toca.
  if (patch.socials !== undefined) {
    values.socials = {};
    await saveBusinessProfile(organizationId, { socials: cleanSocials(patch.socials) });
  }
  if (patch.healthRules !== undefined) values.healthRules = cleanChecklist(patch.healthRules, HEALTH_OPTIONS);
  if (patch.amenities !== undefined) values.amenities = cleanChecklist(patch.amenities, AMENITY_OPTIONS);
  if (patch.hiddenBlocks !== undefined) values.hiddenBlocks = normalizeHiddenBlocks(patch.hiddenBlocks);
  // Dos escrituras separadas (página y metadata de la organización): el SEO va después de que la página quedó guardada.
  const writeSeo = patch.seo !== undefined ? () => writeOrgSeo(organizationId, patch.seo!) : null;
  const extra: ExtraPatch = {};
  if (patch.actionMode !== undefined) extra.actionMode = patch.actionMode;
  if (patch.itemActions !== undefined) extra.itemActions = patch.itemActions;
  if (patch.pageName !== undefined) extra.pageName = patch.pageName;
  if (patch.primaryMediaId !== undefined) extra.primaryMediaId = patch.primaryMediaId;

  try {
    const existing = await findRow(organizationId);
    if (existing) {
      await db
        .update(schema.businessPage)
        .set({ ...values, updatedAt: new Date() })
        .where(scoped(schema.businessPage.organizationId, organizationId, eq(schema.businessPage.id, existing.id)));
    } else {
      await db.insert(schema.businessPage).values({
        id: newId("businessPage"),
        organizationId,
        slug: values.slug ?? (await ensureOrganizationSlug(organizationId)).toLowerCase(),
        ...values,
      });
    }
  } catch (err) {
    if (isUniqueViolation(err)) throw new BusinessPageError("slug_taken", "Esa dirección ya la usa otro negocio. Elige otra.", "slug");
    throw err;
  }
  if (writeSeo) await writeSeo();
  if (Object.keys(extra).length > 0) await writeOrgExtra(organizationId, extra);
  return getBusinessPage(organizationId);
}

/** Borra la configuración de la Página de negocio (vuelve a «Sin crear»; su enlace público deja de existir). Devuelve si había algo. */
export async function deleteBusinessPage(organizationId: string): Promise<boolean> {
  const deleted = await getDb()
    .delete(schema.businessPage)
    .where(scoped(schema.businessPage.organizationId, organizationId))
    .returning({ id: schema.businessPage.id });
  // Sin página no hay SEO que conservar: vuelve a «Sin crear» de verdad.
  if (deleted.length > 0) await clearOrgSeo(organizationId);
  return deleted.length > 0;
}

/* ============================================================ Lectura pública */

export type PublicPageLookup = { ok: true; page: PublicBusinessPage; organizationName: string; seo: ResolvedSeo; /** Color de acento elegido en Marca (hex). */ accent: string } | { ok: false };

/**
 * Resuelve `/negocio/<slug>`. Sin la agenda (plan o bandera), con la suscripción cortada, pausada o inexistente: «no
 * disponible», sin decir cuál (así no se filtra qué negocios existen).
 */
export async function getPublicBusinessPage(slugRaw: string): Promise<PublicPageLookup> {
  const slug = slugRaw.trim().toLowerCase();
  if (!slug || slug.length > 80) return { ok: false };
  const db = getDb();
  const [row] = await db.select().from(schema.businessPage).where(eq(schema.businessPage.slug, slug)).limit(1);
  if (!row || row.status !== "active") return { ok: false };
  const orgId = row.organizationId;

  const [org] = await db
    .select({ name: schema.organization.name, slug: schema.organization.slug, metadata: schema.organization.metadata })
    .from(schema.organization)
    .where(eq(schema.organization.id, orgId))
    .limit(1);
  if (!org) return { ok: false };
  const [access, inactive] = await Promise.all([getPlanAccess(orgId).catch(() => null), subscriptionInactive(orgId).catch(() => null)]);
  if (inactive || (access && !access.unrestricted && !access.modules.includes("agenda"))) return { ok: false };

  const orgSlug = org.slug ?? (await ensureOrganizationSlug(orgId));
  const [events, services_, staffRows, settings, cover, reviews] = await Promise.all([
    // Sin eventos elegidos a mano, la página ofrece TODOS los eventos reservables activos del negocio.
    row.itemIds.length
      ? db.select().from(schema.eventType).where(scoped(schema.eventType.organizationId, orgId, inArray(schema.eventType.id, row.itemIds), notImplicit()))
      : db
          .select()
          .from(schema.eventType)
          .where(scoped(schema.eventType.organizationId, orgId, eq(schema.eventType.status, "active"), notImplicit()))
          .orderBy(asc(schema.eventType.name)),
    db
      .select({
        id: schema.service.id,
        name: schema.service.name,
        description: schema.service.description,
        priceCents: schema.service.priceCents,
        priceMode: schema.service.priceMode,
        durationMinutes: schema.service.durationMinutes,
        active: schema.service.active,
        deletedAt: schema.service.deletedAt,
        isOther: schema.service.isOther,
        category: schema.service.category,
        imageMediaId: schema.service.imageMediaId,
      })
      .from(schema.service)
      .where(scoped(schema.service.organizationId, orgId)),
    row.staffIds.length
      ? db
          .select({ id: schema.staff.id, name: schema.staff.name, imageMediaId: schema.staff.imageMediaId })
          .from(schema.staff)
          .where(scoped(schema.staff.organizationId, orgId, inArray(schema.staff.id, row.staffIds), eq(schema.staff.active, true)))
      : Promise.resolve([]),
    getSettings(orgId),
    resolveCovers(orgId, galleryIds(row)),
    loadPublicReviews(orgId),
  ]);

  const svc = new Map(services_.map((s) => [s.id, s.deletedAt ? "archived" : s.active ? "ok" : "inactive"] as const));
  const staffName = new Map(staffRows.map((s) => [s.id, s.name]));
  const byId = new Map(events.map((e) => [e.id, e]));
  // Orden elegido por el negocio; lo pausado, borrado o con problema simplemente no se ofrece.
  const items: PublicPageItem[] = [];
  /** Servicio del catálogo → ruta de reserva del primer evento mostrado que lo ofrece. */
  const eventOfService = new Map<string, string>();
  const order = row.itemIds.length ? row.itemIds : events.map((e) => e.id);
  for (const id of order) {
    const e = byId.get(id);
    if (!e || e.status !== "active" || eventProblem(e, e.serviceId ? (svc.get(e.serviceId) ?? null) : null)) continue;
    items.push({
      slug: e.slug,
      name: e.name,
      description: e.description,
      color: e.color,
      durationMinutes: e.durationMinutes,
      modalityLabel: MODALITY_LABEL[e.modality],
      pricing: { mode: e.pricingMode, priceCents: e.priceCents, currency: e.currency },
      staffName: e.assignmentMode === "specific" && e.staffId ? (staffName.get(e.staffId) ?? null) : null,
      href: publicEventPath(orgSlug, e.slug),
    });
    if (e.serviceId && !eventOfService.has(e.serviceId)) eventOfService.set(e.serviceId, publicEventPath(orgSlug, e.slug));
  }

  // Bloque «Servicios»: los servicios activos del catálogo (sin «Otro», archivados ni inactivos). Independiente de «Eventos».
  const orgBranding = normalizeBranding((parseOrgMetadata(org.metadata).branding as Parameters<typeof normalizeBranding>[0]) ?? null);
  // Quién da cada servicio: solo si el negocio lo limitó a ciertas personas (sin filas = todo el equipo, no se muestra).
  const [serviceStaffRows, activeStaff] = await Promise.all([
    db.select({ serviceId: schema.serviceStaff.serviceId, staffId: schema.serviceStaff.staffId }).from(schema.serviceStaff).where(scoped(schema.serviceStaff.organizationId, orgId)),
    db.select({ id: schema.staff.id, name: schema.staff.name, imageMediaId: schema.staff.imageMediaId }).from(schema.staff).where(scoped(schema.staff.organizationId, orgId, eq(schema.staff.active, true), eq(schema.staff.acceptsBookings, true))).orderBy(asc(schema.staff.createdAt)),
  ]);
  const activeStaffById = new Map(activeStaff.map((s) => [s.id, { name: s.name, photoUrl: s.imageMediaId ? mediaUrl(s.imageMediaId) : null }]));
  const wholeTeam = activeStaff.map((s) => activeStaffById.get(s.id)!);
  const staffOfService = new Map<string, { name: string; photoUrl: string | null }[]>();
  for (const r of serviceStaffRows) {
    const p = activeStaffById.get(r.staffId);
    if (p) staffOfService.set(r.serviceId, [...(staffOfService.get(r.serviceId) ?? []), p]);
  }
  // «Más populares»: las reservas vigentes (agendadas, realizadas o con pago pendiente) de cada servicio en los últimos meses.
  const since = new Date(Date.now() - POPULARITY_DAYS * 86_400_000);
  const popularity = await db
    .select({ serviceId: schema.booking.serviceId, n: sql<number>`count(*)::int` })
    .from(schema.booking)
    .where(
      scoped(
        schema.booking.organizationId,
        orgId,
        and(
          eq(schema.booking.kind, "session"),
          eq(schema.booking.isTest, false),
          inArray(schema.booking.status, ["agendada", "realizada", "pendiente_pago"]),
          gte(schema.booking.scheduledAt, since)
        )
      )
    )
    .groupBy(schema.booking.serviceId);
  const counts = new Map(popularity.flatMap((r) => (r.serviceId ? [[r.serviceId, r.n] as const] : [])));
  const ranked = rankByPopularity(
    services_.filter((s) => s.active && !s.deletedAt && !s.isOther),
    counts
  );
  // Los más reservados (con reservas de verdad) también salen en «Servicios más populares».
  const popularIds = new Set(ranked.items.filter((s) => (counts.get(s.id) ?? 0) > 0).slice(0, POPULAR_MAX).map((s) => s.id));
  const serviceActions = await loadServiceActions(orgId);
  // Imágenes propias de cada servicio: la portada y luego su galería, solo imágenes LISTAS de ESTE negocio, sin repetir.
  const galleryRows = await db
    .select({ serviceId: schema.serviceMedia.serviceId, mediaId: schema.serviceMedia.mediaId })
    .from(schema.serviceMedia)
    .innerJoin(
      schema.mediaLibraryItem,
      and(
        eq(schema.mediaLibraryItem.id, schema.serviceMedia.mediaId),
        eq(schema.mediaLibraryItem.organizationId, schema.serviceMedia.organizationId),
        eq(schema.mediaLibraryItem.kind, "image"),
        eq(schema.mediaLibraryItem.status, "ready")
      )
    )
    .where(scoped(schema.serviceMedia.organizationId, orgId))
    .orderBy(asc(schema.serviceMedia.serviceId), asc(schema.serviceMedia.sortOrder));
  const coverIds = services_.flatMap((s) => (s.imageMediaId ? [s.imageMediaId] : []));
  const readyCovers = new Set((await resolveCovers(orgId, coverIds)).map((c) => c.id));
  const galleryOfService = new Map<string, string[]>();
  for (const r of galleryRows) galleryOfService.set(r.serviceId, [...(galleryOfService.get(r.serviceId) ?? []), r.mediaId]);
  const imagesOf = (s: { id: string; imageMediaId: string | null }): string[] => {
    const ids = [...(s.imageMediaId && readyCovers.has(s.imageMediaId) ? [s.imageMediaId] : []), ...(galleryOfService.get(s.id) ?? [])];
    return [...new Set(ids)].map(mediaUrl);
  };
  const pageExtra = normalizeExtra(parseOrgMetadata(org.metadata)[EXTRA_KEY]);
  const services: PublicPageService[] = ranked.items
    .map((s) => ({
      name: s.name,
      // Regla de la página → ajuste puntual de la página → modalidad del servicio (sin valor = agendar).
      action: resolveServiceAction(pageExtra.actionMode, serviceActions[s.id], pageExtra.itemActions[s.id]),
      description: s.description,
      durationMinutes: s.durationMinutes,
      priceText: priceLabel(s.priceMode, s.priceCents, orgBranding.currency),
      category: s.category?.trim() || null,
      popular: popularIds.has(s.id),
      // Con un evento propio, su reserva; si no, la reserva interna del servicio (se crea sola al abrirla).
      href: eventOfService.get(s.id) ?? publicEventPath(orgSlug, implicitEventSlug(s.id)),
      // Solo las personas elegidas para este servicio; sin elegidas no se muestra ninguna (nada de relleno con el equipo).
      staff: staffOfService.get(s.id) ?? [],
      images: imagesOf(s),
    }));

  const staffById = new Map(staffRows.map((s) => [s.id, s]));
  // Sin nadie elegido se entiende que todo el equipo activo que recibe citas da el servicio: se muestra completo (si el
  // bloque está visible). Con personas elegidas, solo esas.
  const team = row.staffIds.length
    ? row.staffIds
        .map((id) => staffById.get(id))
        .filter((s): s is NonNullable<typeof s> => !!s)
        .map((s) => ({ name: s.name, photoUrl: s.imageMediaId ? mediaUrl(s.imageMediaId) : null }))
    : wholeTeam;

  // El perfil del negocio (Ajustes → Perfil) es el valor por defecto de lo que esta página no escribió.
  const profile = normalizeProfile(parseOrgMetadata(org.metadata).profile);
  const inPerson = attendsInPerson(profile.modality);
  const own = (v: string | null | undefined) => v?.trim() || null;
  const brandName = publicBusinessName(org.name, orgBranding);
  const extra = normalizeExtra(parseOrgMetadata(org.metadata)[EXTRA_KEY]);
  // El nombre propio de la página (si lo hay) es el título; si no, el de la marca.
  const publicName = extra.pageName ?? brandName;
  const profileAddress = inPerson ? [profile.address, profile.reference].filter(Boolean).join(". ") || null : null;
  // Dirección, mapa, celular y correo son SIEMPRE los del Perfil (una sola fuente); los valores propios que
  // una versión anterior guardó en la página se ignoran al leer.
  const addressText = profileAddress;
  const phone = profile.phone || null;
  const socials = { ...cleanSocials(profile.socials), ...cleanSocials(row.socials) };
  const page: PublicBusinessPage = {
    slug: row.slug,
    name: publicName,
    tagline: row.tagline,
    // La imagen «Principal» va primero; el resto conserva el orden de la galería.
    gallery: primaryFirst(cover, (c) => c.id, extra.primaryMediaId).map((c) => c.url),
    items,
    services,
    servicesByPopularity: ranked.byPopularity,
    logoUrl: orgBranding.logo ? `/api/pagina-negocio/${row.slug}/logo?v=l${orgBranding.logo.version}` : null,
    addressText,
    mapHref: mapHref(inPerson ? profile.mapUrl || null : null, addressText),
    mapEmbedUrl: mapEmbedHref(addressText),
    aboutText: own(row.aboutText) ?? (profile.description || null),
    team,
    hours: hoursRows(settings.weeklyHours),
    contact: {
      phone,
      phoneHref: telHref(phone),
      // Un solo celular público: es también el de WhatsApp si el Perfil dice que lo tiene (o si la página aún guarda el suyo).
      whatsappHref: whatsappHref(
        profile.hasWhatsapp ? phone : null,
        profile.hasWhatsapp ? profile.whatsappMessage : null
      ),
      email: profile.email || null,
      socials: (Object.keys(SOCIAL_KEYS) as SocialKey[]).flatMap((key) => (socials[key] ? [{ key, label: SOCIAL_KEYS[key], url: socials[key]! }] : [])),
    },
    policiesText: row.policiesText,
    health: checklistItems(cleanChecklist(row.healthRules, HEALTH_OPTIONS), HEALTH_OPTIONS),
    amenities: checklistItems(cleanChecklist(row.amenities, AMENITY_OPTIONS), AMENITY_OPTIONS),
    reviews,
  };
  // `hiddenBlocks` se aplica al pintar (`visibleBlocks`); aquí viaja solo lo permitido.
  const shown = applyHidden(page, normalizeHiddenBlocks(row.hiddenBlocks));
  // SEO y compartir: lo escrito por el negocio y, donde no escribió, lo real de la página (ya sin lo oculto). La imagen
  // elegida solo cuenta si sigue siendo una imagen lista de ESTA organización.
  const seo = normalizeSeo(parseOrgMetadata(org.metadata)[SEO_KEY]);
  const seoImage = seo.imageMediaId ? ((await resolveCovers(orgId, [seo.imageMediaId]))[0]?.url ?? null) : null;
  const resolved = resolveSeo(seo, { name: publicName, tagline: shown.tagline, about: shown.aboutText, image: shown.gallery[0] ?? shown.logoUrl }, seoImage);
  return { ok: true, page: shown, organizationName: brandName, seo: resolved, accent: orgBranding.accent };
}

/**
 * Reseñas REALES de la organización. Hoy Lía no tiene ningún modelo de reseñas ni valoraciones (ni propio ni importado
 * de Google), así que no hay nada que leer: devuelve `null` y el bloque no existe. Cuando haya una fuente, aquí se leen
 * SOLO las publicadas de esta organización con `scoped()` y se resumen con `summarizeReviews`. Nunca se inventa nada.
 */
async function loadPublicReviews(_organizationId: string): Promise<PublicReviews | null> {
  return null;
}

/** Un bloque oculto a propósito ni siquiera sale del servidor (no se filtra por el JSON). */
function applyHidden(page: PublicBusinessPage, hidden: readonly PageBlock[]): PublicBusinessPage {
  const h = new Set(hidden);
  return {
    ...page,
    gallery: h.has("gallery") ? [] : page.gallery,
    items: h.has("events") ? [] : page.items,
    services: h.has("services") ? [] : page.services,
    addressText: h.has("location") ? null : page.addressText,
    mapHref: h.has("location") ? null : page.mapHref,
    mapEmbedUrl: h.has("location") ? null : page.mapEmbedUrl,
    aboutText: h.has("about") ? null : page.aboutText,
    team: h.has("team") ? [] : page.team,
    hours: h.has("hours") ? null : page.hours,
    contact: h.has("contact") ? { phone: null, phoneHref: null, whatsappHref: null, email: null, socials: [] } : page.contact,
    policiesText: h.has("policies") ? null : page.policiesText,
    health: h.has("health") ? [] : page.health,
    amenities: h.has("amenities") ? [] : page.amenities,
    reviews: h.has("reviews") ? null : page.reviews,
  };
}
