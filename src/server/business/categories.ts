import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { categoryKey, normalizeHex, type CategoryColorMode } from "@/lib/category-color";
import { SERVICE_CATEGORY_MAX } from "@/lib/salon/schemas";
import { SalonError } from "@/server/business/http";
import { setCategoryColor } from "@/server/business/category-colors";

/**
 * Categorías de servicio — la pantalla que las administra (Servicios → Categorías).
 *
 * Una categoría NO es una tabla: es el texto libre `service.category` de cada servicio, más (opcional) su color en
 * `service_category_color`, unido por la llave `categoryKey` (sin mayúsculas ni espacios de más). Aquí se listan juntas,
 * y se crean (solo con color), se renombran / unen y se eliminan. Eliminar una categoría NUNCA borra servicios: los deja
 * «sin categoría». Todo por `scoped()`.
 */

export type CategoryDto = {
  name: string;
  /** Servicios con esta categoría (todos, activos o no). */
  services: number;
  /** De ellos, los activos. */
  active: number;
  colorHex: string | null;
  colorMode: CategoryColorMode;
};

export type CategoriesDto = {
  categories: CategoryDto[];
  /** Servicios que no tienen categoría. */
  uncategorized: number;
};

const svc = schema.service;
const color = schema.serviceCategoryColor;

/** La misma llave que `categoryKey`, en SQL: minúsculas, espacios simples y sin bordes. */
const keySql = sql`lower(btrim(regexp_replace(${svc.category}, '\\s+', ' ', 'g')))`;

/** Limpia el nombre como el formulario de servicio: espacios simples y sin bordes. */
export function cleanCategoryName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name) throw new SalonError("invalid", 422, "Escribe el nombre de la categoría");
  if (name.length > SERVICE_CATEGORY_MAX) {
    throw new SalonError("invalid", 422, `La categoría tiene máximo ${SERVICE_CATEGORY_MAX} caracteres`);
  }
  return name;
}

export async function listCategories(organizationId: string): Promise<CategoriesDto> {
  const db = getDb();
  const [services, colors] = await Promise.all([
    db.select({ category: svc.category, active: svc.active }).from(svc).where(scoped(svc.organizationId, organizationId)),
    db.select().from(color).where(scoped(color.organizationId, organizationId)),
  ]);

  type Acc = { spellings: Map<string, number>; services: number; active: number };
  const byKey = new Map<string, Acc>();
  let uncategorized = 0;
  for (const s of services) {
    const name = s.category?.replace(/\s+/g, " ").trim();
    if (!name) {
      uncategorized += 1;
      continue;
    }
    const key = categoryKey(name);
    const acc = byKey.get(key) ?? { spellings: new Map(), services: 0, active: 0 };
    acc.spellings.set(name, (acc.spellings.get(name) ?? 0) + 1);
    acc.services += 1;
    if (s.active) acc.active += 1;
    byKey.set(key, acc);
  }
  const colorByKey = new Map(colors.map((c) => [c.nameKey, c]));

  const out: CategoryDto[] = [];
  for (const [key, acc] of byKey) {
    // El nombre que más se usa; con empate, el que empieza en mayúscula y luego el alfabético.
    const inicial = (n: string) => (n.charAt(0) !== n.charAt(0).toLowerCase() ? 0 : 1);
    const name = [...acc.spellings.entries()].sort((a, b) => b[1] - a[1] || inicial(a[0]) - inicial(b[0]) || a[0].localeCompare(b[0], "es"))[0]![0];
    const c = colorByKey.get(key);
    out.push({ name: c?.name ?? name, services: acc.services, active: acc.active, colorHex: c?.colorHex ?? null, colorMode: c?.colorMode ?? "soft" });
  }
  // Una categoría creada con color y todavía sin servicios.
  for (const c of colors) {
    if (!byKey.has(c.nameKey)) out.push({ name: c.name, services: 0, active: 0, colorHex: c.colorHex, colorMode: c.colorMode });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, "es"));
  return { categories: out, uncategorized };
}

/** Crea una categoría vacía (con su color): queda disponible para elegirla al crear o editar un servicio. */
export async function createCategory(
  organizationId: string,
  input: { name: string; colorHex: string; colorMode: CategoryColorMode }
): Promise<void> {
  const name = cleanCategoryName(input.name);
  const hex = normalizeHex(input.colorHex);
  if (!hex) throw new SalonError("invalid", 422, "Color no válido: usa #RRGGBB");
  const { categories } = await listCategories(organizationId);
  if (categories.some((c) => categoryKey(c.name) === categoryKey(name))) {
    throw new SalonError("category_exists", 409, `Ya existe la categoría «${name}»`);
  }
  await setCategoryColor(organizationId, { name, colorHex: hex, colorMode: input.colorMode });
}

/**
 * Renombra una categoría. Si el nombre nuevo ya es de OTRA categoría, se UNEN: sus servicios pasan a esa y se queda
 * con el color de esa. Devuelve cuántos servicios cambiaron y si hubo unión.
 */
export async function renameCategory(
  organizationId: string,
  fromRaw: string,
  toRaw: string
): Promise<{ moved: number; merged: boolean }> {
  const from = cleanCategoryName(fromRaw);
  const to = cleanCategoryName(toRaw);
  const fromKey = categoryKey(from);
  const toKey = categoryKey(to);

  return getDb().transaction(async (tx) => {
    const fromColor = (await tx.select().from(color).where(scoped(color.organizationId, organizationId, eq(color.nameKey, fromKey))))[0];
    const toColor = fromKey === toKey ? undefined : (await tx.select().from(color).where(scoped(color.organizationId, organizationId, eq(color.nameKey, toKey))))[0];
    const [{ n: fromServices } = { n: 0 }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(svc)
      .where(scoped(svc.organizationId, organizationId, sql`${keySql} = ${fromKey}`));
    if (!fromColor && fromServices === 0) throw new SalonError("not_found", 404, `No existe la categoría «${from}»`);

    const [{ n: toServices } = { n: 0 }] =
      fromKey === toKey
        ? [{ n: 0 }]
        : await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(svc)
            .where(scoped(svc.organizationId, organizationId, sql`${keySql} = ${toKey}`));
    const merged = fromKey !== toKey && (toServices > 0 || !!toColor);

    const moved = await tx
      .update(svc)
      .set({ category: to })
      .where(scoped(svc.organizationId, organizationId, sql`${keySql} = ${fromKey}`))
      .returning({ id: svc.id });

    if (fromColor) {
      if (fromKey === toKey) {
        await tx.update(color).set({ name: to, updatedAt: new Date() }).where(eq(color.id, fromColor.id));
      } else if (toColor) {
        // Al unir, manda el color de la categoría que ya existía.
        await tx.delete(color).where(eq(color.id, fromColor.id));
      } else {
        await tx.update(color).set({ name: to, nameKey: toKey, updatedAt: new Date() }).where(eq(color.id, fromColor.id));
      }
    } else if (toColor) {
      await tx.update(color).set({ name: toColor.name }).where(eq(color.id, toColor.id));
    }
    // Quien tomó el nombre de otra categoría ya existente conserva el nombre de ESA (su ortografía).
    if (toColor && moved.length > 0) {
      await tx.update(svc).set({ category: toColor.name }).where(scoped(svc.organizationId, organizationId, sql`${keySql} = ${toKey}`));
    }
    return { moved: moved.length, merged };
  });
}

/** Elimina la categoría: sus servicios quedan «sin categoría» (no se borra ninguno) y se quita su color. */
export async function deleteCategory(organizationId: string, nameRaw: string): Promise<{ affected: number }> {
  const name = cleanCategoryName(nameRaw);
  const key = categoryKey(name);
  return getDb().transaction(async (tx) => {
    const had = await tx.select({ id: color.id }).from(color).where(scoped(color.organizationId, organizationId, eq(color.nameKey, key)));
    const moved = await tx
      .update(svc)
      .set({ category: null })
      .where(scoped(svc.organizationId, organizationId, sql`${keySql} = ${key}`))
      .returning({ id: svc.id });
    if (moved.length === 0 && had.length === 0) throw new SalonError("not_found", 404, `No existe la categoría «${name}»`);
    await tx.delete(color).where(scoped(color.organizationId, organizationId, eq(color.nameKey, key)));
    return { affected: moved.length };
  });
}
