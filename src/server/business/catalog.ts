import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import type { ComboInput, ServiceInput } from "@/lib/salon/schemas";
import type { CatalogGalleryItemDto, ComboDto, ServiceDto } from "@/lib/salon/types";
import { catalogGalleryMap, galleryOf, setCatalogGallery } from "@/server/business/catalog-media";
import { comboStaffMap, serviceStaffMap } from "@/server/business/catalog-staff";
import { assertImageOwned } from "@/server/business/refs";
import { loadServiceActions, setServiceAction } from "@/server/business/service-action";
import { loadServiceExtras, setServiceExtras } from "@/server/business/service-extras";
import type { ServiceAction } from "@/lib/business-page";
import {
  FOREIGN_KEY_VIOLATION,
  isPgError,
  SalonError,
  UNIQUE_VIOLATION,
} from "@/server/business/http";

/**
 * Módulo SALON — catálogo: servicios regulares y ofertas de publicidad.
 *
 * Cada servicio u oferta puede llevar una imagen de la biblioteca de Medios y
 * una lista de los profesionales que lo dan (sin lista = todo el equipo).
 *
 * Servicios (0104): eliminar uno SIN historial lo borra; CON historial (ventas, ítems de venta o citas) lo
 * ARCHIVA (`deleted_at`, `active = false`): las ventas lo siguen referenciando, así que no se toca ni un monto
 * ni una comisión; en el historial se muestra «Servicio sin nombre». Un archivado no aparece en el catálogo ni
 * se puede editar, reactivar, vender ni agendar. Ofertas: si ya tienen ventas, la base impide borrarlas y la
 * respuesta lo dice con un 409 `in_use` para que la UI ofrezca desactivarlas.
 */

type ServiceRow = typeof schema.service.$inferSelect;
type ComboRow = typeof schema.combo.$inferSelect;
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/** La URL pública del archivo de un medio de la biblioteca. */
function imageUrlOf(mediaId: string | null): string | null {
  return mediaId ? `/api/medios/${mediaId}/archivo` : null;
}

function toServiceDto(r: ServiceRow, staffIds: string[], gallery: CatalogGalleryItemDto[] = [], bookingAction: ServiceAction = "book", extraIds: string[] = []): ServiceDto {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    category: r.category ?? null,
    bookingAction,
    extraIds,
    priceCents: r.priceCents,
    priceMode: r.priceMode,
    durationMinutes: r.durationMinutes,
    defaultCommissionPercentage: r.defaultCommissionPercentage ?? null,
    active: r.active,
    imageMediaId: r.imageMediaId,
    imageUrl: imageUrlOf(r.imageMediaId),
    staffIds,
    gallery,
  };
}

function toComboDto(
  r: ComboRow,
  staffIds: string[],
  gallery: CatalogGalleryItemDto[] = [],
  serviceIds: string[] = []
): ComboDto {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    priceCents: r.priceCents,
    durationMinutes: r.durationMinutes,
    keywordTrigger: r.keywordTrigger,
    active: r.active,
    imageMediaId: r.imageMediaId,
    imageUrl: imageUrlOf(r.imageMediaId),
    staffIds,
    serviceIds,
    gallery,
  };
}

const IN_USE = (what: string) =>
  new SalonError(
    "in_use",
    409,
    `${what} ya tiene ventas registradas y no se puede eliminar. Desactívalo para que deje de ofrecerse.`
  );

/* --------------------- imagen y profesionales (comunes) --------------------- */

/**
 * Imagen y profesionales que llegan del formulario, comprobados contra la
 * organización: un id ajeno o borrado se rechaza con un mensaje claro en vez de
 * guardar una referencia rota (o, peor, la de otro negocio).
 */
async function assertRefs(
  tx: Tx,
  organizationId: string,
  refs: { imageMediaId?: string | null; staffIds?: string[] }
): Promise<void> {
  await assertImageOwned(tx, organizationId, refs.imageMediaId);
  if (refs.staffIds && refs.staffIds.length > 0) {
    const found = await tx
      .select({ id: schema.staff.id })
      .from(schema.staff)
      .where(
        scoped(schema.staff.organizationId, organizationId, inArray(schema.staff.id, refs.staffIds))
      );
    if (found.length !== refs.staffIds.length) {
      throw new SalonError(
        "staff_not_found",
        422,
        "Alguno de los profesionales elegidos ya no existe. Revisa la lista."
      );
    }
  }
}

/** Reemplaza los profesionales de un servicio. `[]` = todo el equipo (sin filas). */
async function setServiceStaff(
  tx: Tx,
  organizationId: string,
  serviceId: string,
  ids: string[]
): Promise<void> {
  await tx.delete(schema.serviceStaff).where(eq(schema.serviceStaff.serviceId, serviceId));
  if (ids.length > 0) {
    await tx
      .insert(schema.serviceStaff)
      .values(ids.map((staffId) => ({ organizationId, serviceId, staffId })));
  }
}

/** Reemplaza los profesionales de una oferta. `[]` = todo el equipo (sin filas). */
async function setComboStaff(
  tx: Tx,
  organizationId: string,
  comboId: string,
  ids: string[]
): Promise<void> {
  await tx.delete(schema.comboStaff).where(eq(schema.comboStaff.comboId, comboId));
  if (ids.length > 0) {
    await tx
      .insert(schema.comboStaff)
      .values(ids.map((staffId) => ({ organizationId, comboId, staffId })));
  }
}

/** Los servicios elegidos de una oferta deben ser de este negocio y no estar archivados. */
async function assertComboServices(tx: Tx, organizationId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const found = await tx
    .select({ id: schema.service.id })
    .from(schema.service)
    .where(
      scoped(
        schema.service.organizationId,
        organizationId,
        inArray(schema.service.id, ids),
        isNull(schema.service.deletedAt)
      )
    );
  if (found.length !== ids.length) {
    throw new SalonError(
      "service_not_found",
      422,
      "Alguno de los servicios elegidos ya no existe. Revisa la lista."
    );
  }
}

/** Reemplaza los servicios de una oferta, conservando el orden en que llegan. `[]` = ninguno. */
async function setComboServices(
  tx: Tx,
  organizationId: string,
  comboId: string,
  ids: string[]
): Promise<void> {
  await tx.delete(schema.comboService).where(eq(schema.comboService.comboId, comboId));
  if (ids.length > 0) {
    await tx
      .insert(schema.comboService)
      .values(ids.map((serviceId, sortOrder) => ({ organizationId, comboId, serviceId, sortOrder })));
  }
}

/** Servicios incluidos de cada oferta (sin los archivados), en su orden. */
async function comboServiceMap(organizationId: string): Promise<Map<string, string[]>> {
  const rows = await getDb()
    .select({ comboId: schema.comboService.comboId, serviceId: schema.comboService.serviceId })
    .from(schema.comboService)
    .innerJoin(schema.service, eq(schema.service.id, schema.comboService.serviceId))
    .where(scoped(schema.comboService.organizationId, organizationId, isNull(schema.service.deletedAt)))
    .orderBy(asc(schema.comboService.sortOrder));
  const map = new Map<string, string[]>();
  for (const r of rows) map.set(r.comboId, [...(map.get(r.comboId) ?? []), r.serviceId]);
  return map;
}

async function comboServiceIds(tx: Tx, organizationId: string, id: string): Promise<string[]> {
  const rows = await tx
    .select({ serviceId: schema.comboService.serviceId })
    .from(schema.comboService)
    .innerJoin(schema.service, eq(schema.service.id, schema.comboService.serviceId))
    .where(
      scoped(
        schema.comboService.organizationId,
        organizationId,
        eq(schema.comboService.comboId, id),
        isNull(schema.service.deletedAt)
      )
    )
    .orderBy(asc(schema.comboService.sortOrder));
  return rows.map((r) => r.serviceId);
}

async function serviceStaffIds(tx: Tx, organizationId: string, id: string): Promise<string[]> {
  const rows = await tx
    .select({ staffId: schema.serviceStaff.staffId })
    .from(schema.serviceStaff)
    .where(
      and(
        eq(schema.serviceStaff.organizationId, organizationId),
        eq(schema.serviceStaff.serviceId, id)
      )
    );
  return rows.map((r) => r.staffId);
}

async function comboStaffIds(tx: Tx, organizationId: string, id: string): Promise<string[]> {
  const rows = await tx
    .select({ staffId: schema.comboStaff.staffId })
    .from(schema.comboStaff)
    .where(
      and(eq(schema.comboStaff.organizationId, organizationId), eq(schema.comboStaff.comboId, id))
    );
  return rows.map((r) => r.staffId);
}

/* ------------------------------ servicios ------------------------------ */

/** Activos y desactivados; los ARCHIVADOS (eliminados con historial) nunca salen en el catálogo. */
export async function listServices(organizationId: string): Promise<ServiceDto[]> {
  const rows = await getDb()
    .select()
    .from(schema.service)
    .where(
      scoped(
        schema.service.organizationId,
        organizationId,
        eq(schema.service.isOther, false),
        isNull(schema.service.deletedAt)
      )
    )
    .orderBy(asc(schema.service.name));
  const [staffBy, galleryBy, actions, extras] = await Promise.all([
    serviceStaffMap(organizationId),
    catalogGalleryMap(organizationId, "service"),
    loadServiceActions(organizationId),
    loadServiceExtras(organizationId),
  ]);
  return rows.map((r) => toServiceDto(r, staffBy.get(r.id) ?? [], galleryBy.get(r.id) ?? [], actions[r.id] ?? "book", extras[r.id] ?? []));
}

export async function createService(
  organizationId: string,
  input: ServiceInput
): Promise<ServiceDto> {
  return getDb().transaction(async (tx) => {
    await assertRefs(tx, organizationId, input);
    const [row] = await tx
      .insert(schema.service)
      .values({
        id: newId("service"),
        organizationId,
        name: input.name,
        description: input.description ?? null,
        category: input.category ?? null,
        priceCents: input.priceCents,
        priceMode: input.priceMode ?? "fixed",
        durationMinutes: input.durationMinutes ?? null,
        defaultCommissionPercentage: input.defaultCommissionPercentage ?? null,
        active: input.active ?? true,
        imageMediaId: input.imageMediaId ?? null,
      })
      .returning();
    const staffIds = input.staffIds ?? [];
    await setServiceStaff(tx, organizationId, row!.id, staffIds);
    // 0106 — La galería del agente, en la MISMA transacción: si un medio no vale, el servicio tampoco se crea.
    const gallery = input.galleryMediaIds ?? [];
    if (gallery.length > 0) await setCatalogGallery(tx, organizationId, "service", row!.id, gallery, []);
    return {
      ...toServiceDto(row!, staffIds, await galleryOf(tx, organizationId, "service", row!.id)),
      bookingAction: await saveAction(organizationId, row!.id, input.bookingAction),
      extraIds: await saveExtras(organizationId, row!.id, input.extraIds),
    };
  });
}

export async function updateService(
  organizationId: string,
  id: string,
  patch: Partial<ServiceInput>
): Promise<ServiceDto> {
  return getDb().transaction(async (tx) => {
    await assertRefs(tx, organizationId, patch);
    const [row] = await tx
      .update(schema.service)
      .set({
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.description !== undefined && { description: patch.description }),
        ...(patch.category !== undefined && { category: patch.category }),
        ...(patch.priceCents !== undefined && { priceCents: patch.priceCents }),
        ...(patch.priceMode !== undefined && { priceMode: patch.priceMode }),
        ...(patch.durationMinutes !== undefined && {
          durationMinutes: patch.durationMinutes,
        }),
        ...(patch.defaultCommissionPercentage !== undefined && {
          defaultCommissionPercentage: patch.defaultCommissionPercentage,
        }),
        ...(patch.active !== undefined && { active: patch.active }),
        ...(patch.imageMediaId !== undefined && { imageMediaId: patch.imageMediaId }),
        updatedAt: new Date(),
      })
      // Un archivado no se edita ni se reactiva: para el catálogo ya no existe.
      .where(
        scoped(
          schema.service.organizationId,
          organizationId,
          eq(schema.service.id, id),
          isNull(schema.service.deletedAt)
        )
      )
      .returning();
    if (!row) throw new SalonError("not_found", 404, "El servicio no existe");
    if (patch.staffIds !== undefined) await setServiceStaff(tx, organizationId, id, patch.staffIds);
    // 0106 — Ausente no toca la galería; `[]` la vacía. Si un medio no vale, nada de este PATCH se guarda.
    if (patch.galleryMediaIds !== undefined) {
      await setCatalogGallery(tx, organizationId, "service", id, patch.galleryMediaIds);
    }
    const dto = toServiceDto(row, await serviceStaffIds(tx, organizationId, id), await galleryOf(tx, organizationId, "service", id));
    return { ...dto, bookingAction: await saveAction(organizationId, id, patch.bookingAction), extraIds: await saveExtras(organizationId, id, patch.extraIds) };
  });
}

/** Guarda los extras (si vinieron) y devuelve los vigentes; sin valor, no toca nada. */
async function saveExtras(organizationId: string, serviceId: string, ids: string[] | undefined): Promise<string[]> {
  if (ids) return setServiceExtras(organizationId, serviceId, ids);
  return (await loadServiceExtras(organizationId))[serviceId] ?? [];
}

/** Guarda la modalidad (si vino) y devuelve la vigente; sin valor, no toca nada. */
async function saveAction(organizationId: string, serviceId: string, action: ServiceAction | undefined): Promise<ServiceAction> {
  if (action) {
    await setServiceAction(organizationId, serviceId, action);
    return action;
  }
  return (await loadServiceActions(organizationId))[serviceId] ?? "book";
}

/** Lo que tiene un servicio en su historial: decide si eliminar lo BORRA o lo ARCHIVA. */
export type ServiceRemovalImpact = {
  /** Ventas o ítems de venta que lo llevan. */
  sales: number;
  /** Citas (de cualquier fecha y estado) que lo llevan. */
  bookings: number;
  /** De esas, las agendadas desde ahora: se podrán cobrar igual, pero no se agendan nuevas. */
  upcomingBookings: number;
  /** `archive` si tiene cualquier historial; `delete` si no tiene nada. */
  action: "delete" | "archive";
};

async function impactOf(tx: Tx, organizationId: string, id: string): Promise<ServiceRemovalImpact> {
  const rows = await tx.execute<{ sales: number; bookings: number; upcoming: number }>(sql`
    select
      (select count(*)::int from ${schema.serviceSale} s
        where s.organization_id = ${organizationId} and s.service_id = ${id})
      + (select count(*)::int from ${schema.serviceSaleItem} i
        where i.organization_id = ${organizationId} and i.service_id = ${id}) as sales,
      (select count(*)::int from ${schema.booking} b
        where b.organization_id = ${organizationId} and b.service_id = ${id}) as bookings,
      (select count(*)::int from ${schema.booking} b
        where b.organization_id = ${organizationId} and b.service_id = ${id}
          and b.status = 'agendada' and b.scheduled_at >= now()) as upcoming
  `);
  const counts = rows[0];
  const sales = Number(counts?.sales ?? 0);
  const bookings = Number(counts?.bookings ?? 0);
  return {
    sales,
    bookings,
    upcomingBookings: Number(counts?.upcoming ?? 0),
    action: sales + bookings > 0 ? "archive" : "delete",
  };
}

/** El servicio vivo (ni «Otro» ni archivado) de la organización, o 404. */
async function liveService(tx: Tx, organizationId: string, id: string): Promise<ServiceRow> {
  const [row] = await tx
    .select()
    .from(schema.service)
    .where(
      scoped(
        schema.service.organizationId,
        organizationId,
        eq(schema.service.id, id),
        eq(schema.service.isOther, false),
        isNull(schema.service.deletedAt)
      )
    )
    .limit(1);
  if (!row) throw new SalonError("not_found", 404, "El servicio no existe");
  return row;
}

/** Qué pasará si se elimina (para que el diálogo lo explique ANTES de confirmar). */
export async function serviceRemovalImpact(
  organizationId: string,
  id: string
): Promise<ServiceRemovalImpact> {
  return getDb().transaction(async (tx) => {
    await liveService(tx, organizationId, id);
    return impactOf(tx, organizationId, id);
  });
}

/**
 * Eliminar un servicio. Sin historial → se borra. Con historial (ventas, ítems o citas) → se ARCHIVA
 * (`deleted_at = now()`, `active = false`) y se conserva su nombre en la base para auditoría. Nunca toca
 * ventas, comisiones, citas ni cierres de Caja.
 */
export async function deleteService(
  organizationId: string,
  id: string
): Promise<{ action: "deleted" | "archived" }> {
  return getDb().transaction(async (tx) => {
    await liveService(tx, organizationId, id);
    const impact = await impactOf(tx, organizationId, id);
    const archive = async () => {
      await tx
        .update(schema.service)
        .set({ deletedAt: new Date(), active: false, updatedAt: new Date() })
        .where(scoped(schema.service.organizationId, organizationId, eq(schema.service.id, id)));
      return { action: "archived" as const };
    };
    if (impact.action === "archive") return archive();
    try {
      // Punto de guardado: si otra referencia lo impide (una venta que entró justo ahora), se archiva igual.
      return await tx.transaction(async (sp) => {
        await sp
          .delete(schema.service)
          .where(scoped(schema.service.organizationId, organizationId, eq(schema.service.id, id)));
        return { action: "deleted" as const };
      });
    } catch (err) {
      if (isPgError(err, FOREIGN_KEY_VIOLATION)) return archive();
      throw err;
    }
  });
}

/* ------------------------------- combos -------------------------------- */

const KEYWORD_TAKEN = new SalonError(
  "keyword_taken",
  409,
  "Esa palabra clave ya la usa otra oferta. Elige una distinta."
);

export async function listCombos(organizationId: string): Promise<ComboDto[]> {
  const rows = await getDb()
    .select()
    .from(schema.combo)
    .where(scoped(schema.combo.organizationId, organizationId))
    .orderBy(asc(schema.combo.name));
  const [staffBy, galleryBy, servicesBy] = await Promise.all([
    comboStaffMap(organizationId),
    catalogGalleryMap(organizationId, "combo"),
    comboServiceMap(organizationId),
  ]);
  return rows.map((r) =>
    toComboDto(r, staffBy.get(r.id) ?? [], galleryBy.get(r.id) ?? [], servicesBy.get(r.id) ?? [])
  );
}

export async function createCombo(
  organizationId: string,
  input: ComboInput
): Promise<ComboDto> {
  try {
    return await getDb().transaction(async (tx) => {
      await assertRefs(tx, organizationId, input);
      await assertComboServices(tx, organizationId, input.serviceIds ?? []);
      const [row] = await tx
        .insert(schema.combo)
        .values({
          id: newId("combo"),
          organizationId,
          name: input.name,
          // La columna no admite nulo: «sin descripción» se guarda como texto vacío.
          description: input.description ?? "",
          priceCents: input.priceCents,
          durationMinutes: input.durationMinutes ?? null,
          keywordTrigger: input.keywordTrigger ?? null,
          active: input.active ?? true,
          imageMediaId: input.imageMediaId ?? null,
        })
        .returning();
      const staffIds = input.staffIds ?? [];
      await setComboStaff(tx, organizationId, row!.id, staffIds);
      const serviceIds = input.serviceIds ?? [];
      await setComboServices(tx, organizationId, row!.id, serviceIds);
      // 0106 — La galería del agente, en la MISMA transacción.
      const gallery = input.galleryMediaIds ?? [];
      if (gallery.length > 0) await setCatalogGallery(tx, organizationId, "combo", row!.id, gallery, []);
      return toComboDto(row!, staffIds, await galleryOf(tx, organizationId, "combo", row!.id), serviceIds);
    });
  } catch (err) {
    if (isPgError(err, UNIQUE_VIOLATION)) throw KEYWORD_TAKEN;
    throw err;
  }
}

export async function updateCombo(
  organizationId: string,
  id: string,
  patch: Partial<ComboInput>
): Promise<ComboDto> {
  try {
    return await getDb().transaction(async (tx) => {
      await assertRefs(tx, organizationId, patch);
      await assertComboServices(tx, organizationId, patch.serviceIds ?? []);
      const set = {
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.description !== undefined && { description: patch.description ?? "" }),
        ...(patch.priceCents !== undefined && { priceCents: patch.priceCents }),
        ...(patch.durationMinutes !== undefined && {
          durationMinutes: patch.durationMinutes,
        }),
        ...(patch.keywordTrigger !== undefined && {
          keywordTrigger: patch.keywordTrigger,
        }),
        ...(patch.active !== undefined && { active: patch.active }),
        ...(patch.imageMediaId !== undefined && { imageMediaId: patch.imageMediaId }),
      };
      const where = scoped(schema.combo.organizationId, organizationId, eq(schema.combo.id, id));
      // Un PATCH que solo cambia profesionales no tiene nada que poner en la fila
      // (la oferta no lleva `updated_at`): Drizzle no admite un UPDATE vacío.
      const [row] =
        Object.keys(set).length > 0
          ? await tx.update(schema.combo).set(set).where(where).returning()
          : await tx.select().from(schema.combo).where(where).limit(1);
      if (!row) throw new SalonError("not_found", 404, "La oferta no existe");
      if (patch.staffIds !== undefined) await setComboStaff(tx, organizationId, id, patch.staffIds);
      // Ausente no toca los servicios incluidos; `[]` los quita todos.
      if (patch.serviceIds !== undefined) await setComboServices(tx, organizationId, id, patch.serviceIds);
      // 0106 — Ausente no toca la galería; `[]` la vacía.
      if (patch.galleryMediaIds !== undefined) {
        await setCatalogGallery(tx, organizationId, "combo", id, patch.galleryMediaIds);
      }
      return toComboDto(
        row,
        await comboStaffIds(tx, organizationId, id),
        await galleryOf(tx, organizationId, "combo", id),
        await comboServiceIds(tx, organizationId, id)
      );
    });
  } catch (err) {
    if (isPgError(err, UNIQUE_VIOLATION)) throw KEYWORD_TAKEN;
    throw err;
  }
}

export async function deleteCombo(organizationId: string, id: string): Promise<void> {
  try {
    const rows = await getDb()
      .delete(schema.combo)
      .where(scoped(schema.combo.organizationId, organizationId, eq(schema.combo.id, id)))
      .returning({ id: schema.combo.id });
    if (rows.length === 0) throw new SalonError("not_found", 404, "La oferta no existe");
  } catch (err) {
    if (isPgError(err, FOREIGN_KEY_VIOLATION)) throw IN_USE("Esta oferta");
    throw err;
  }
}

/**
 * Eliminar varios servicios u ofertas a la vez. Cada uno por separado (una clave foránea fallida aborta
 * la transacción que la contiene): el que nunca se vendió se borra; el que ya tiene ventas no se puede
 * borrar sin romper el historial de Caja, así que se DESACTIVA (deja de ofrecerse y todo se conserva).
 * Un id que no es de esta organización se ignora.
 */
export async function removeCatalogItems(
  organizationId: string,
  kind: "service" | "combo",
  ids: string[]
): Promise<{ deleted: number; deactivated: number; archived: number; missing: number }> {
  const out = { deleted: 0, deactivated: 0, archived: 0, missing: 0 };
  for (const id of ids) {
    try {
      if (kind === "service") {
        // Servicios (0104): sin historial se borra, con historial se archiva (nunca solo «se desactiva»).
        const { action } = await deleteService(organizationId, id);
        if (action === "archived") out.archived += 1;
        else out.deleted += 1;
        continue;
      }
      await deleteCombo(organizationId, id);
      out.deleted += 1;
    } catch (err) {
      if (!(err instanceof SalonError)) throw err;
      if (err.code === "not_found") {
        out.missing += 1;
      } else if (err.code === "in_use" && kind === "combo") {
        await getDb()
          .update(schema.combo)
          .set({ active: false })
          .where(scoped(schema.combo.organizationId, organizationId, eq(schema.combo.id, id)));
        out.deactivated += 1;
      } else {
        throw err;
      }
    }
  }
  return out;
}

/** Los ids de servicios que existen en esta organización (para validar comisiones). Los archivados no cuentan. */
export async function existingServiceIds(
  organizationId: string,
  ids: string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await getDb()
    .select({ id: schema.service.id })
    .from(schema.service)
    .where(scoped(schema.service.organizationId, organizationId, isNull(schema.service.deletedAt)));
  const wanted = new Set(ids);
  return new Set(rows.map((r) => r.id).filter((id) => wanted.has(id)));
}
