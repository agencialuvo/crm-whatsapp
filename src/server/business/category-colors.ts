import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { categoryKey, normalizeHex, type CategoryColorMode } from "@/lib/category-color";
import type { CategoryColorInput } from "@/lib/salon/schemas";

/**
 * 0128 — Color de las categorías de servicio en la agenda. Solo PRESENTACIÓN: una categoría sin fila se
 * pinta con el neutro. El único escritor de `service_category_color`.
 */

export type CategoryColorDto = { name: string; colorHex: string; colorMode: CategoryColorMode };

const t = schema.serviceCategoryColor;

export async function listCategoryColors(organizationId: string): Promise<CategoryColorDto[]> {
  const rows = await getDb().select().from(t).where(scoped(t.organizationId, organizationId));
  return rows
    .map((r) => ({ name: r.name, colorHex: r.colorHex, colorMode: r.colorMode }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

/** Para las consultas de la agenda: llave de la categoría → su color. */
export async function categoryColorMap(
  organizationId: string
): Promise<Map<string, { hex: string; mode: CategoryColorMode }>> {
  const out = new Map<string, { hex: string; mode: CategoryColorMode }>();
  for (const r of await listCategoryColors(organizationId)) out.set(categoryKey(r.name), { hex: r.colorHex, mode: r.colorMode });
  return out;
}

/** El color de la categoría de un servicio (null = sin categoría o sin color elegido). */
export function colorOfCategory(
  map: Map<string, { hex: string; mode: CategoryColorMode }>,
  category: string | null | undefined
): { hex: string; mode: CategoryColorMode } | null {
  if (!category) return null;
  return map.get(categoryKey(category)) ?? null;
}

/** Fija (o, con `colorHex: null`, quita) el color de una categoría. Idempotente por nombre sin distinguir mayúsculas. */
export async function setCategoryColor(organizationId: string, input: CategoryColorInput): Promise<void> {
  const name = input.name.replace(/\s+/g, " ").trim();
  const key = categoryKey(name);
  const db = getDb();
  if (input.colorHex === null) {
    await db.delete(t).where(scoped(t.organizationId, organizationId, eq(t.nameKey, key)));
    return;
  }
  const hex = normalizeHex(input.colorHex);
  if (!hex) return;
  await db
    .insert(t)
    .values({ id: newId("serviceCategoryColor"), organizationId, name, nameKey: key, colorHex: hex, colorMode: input.colorMode })
    .onConflictDoUpdate({
      target: [t.organizationId, t.nameKey],
      set: { name, colorHex: hex, colorMode: input.colorMode, updatedAt: new Date() },
      setWhere: and(eq(t.organizationId, organizationId)),
    });
}
