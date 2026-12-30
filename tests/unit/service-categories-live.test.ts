import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Administrar las categorías de servicio (Servicios → Categorías) contra PostgreSQL REAL (`pnpm test:db`): listar con
 * conteos, crear con color, renombrar, unir, eliminar y el aislamiento entre organizaciones. Crea sus propias
 * organizaciones y las borra al final.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("categorías de servicio contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let inArray: (typeof import("drizzle-orm"))["inArray"];
  let cats: typeof import("@/server/business/categories");
  let colores: typeof import("@/server/business/category-colors");

  const tag = Date.now().toString(36);
  const org = `org_cat${tag}`;
  const otra = `org_cat2${tag}`;

  async function servicio(id: string, organizationId: string, category: string | null, active = true) {
    await db.insert(schema.service).values({ id: `srv_${id}${tag}`, organizationId, name: `Servicio ${id}`, priceCents: 1000, category, active });
  }
  const categoriaDe = async (id: string) => (await db.select().from(schema.service).where(eq(schema.service.id, `srv_${id}${tag}`)))[0]!.category;

  beforeAll(async () => {
    ({ eq, inArray } = await import("drizzle-orm"));
    const l = await import("@/lib/db");
    db = l.getDb();
    schema = l.schema;
    cats = await import("@/server/business/categories");
    colores = await import("@/server/business/category-colors");
    await db.insert(schema.organization).values([
      { id: org, name: `Categorías ${tag}` },
      { id: otra, name: `Categorías ajena ${tag}` },
    ]);
    await servicio("a", org, "Corte");
    await servicio("b", org, "corte ", false); // otra ortografía de la misma categoría, desactivado
    await servicio("c", org, "Barba");
    await servicio("d", org, null);
    await servicio("x", otra, "Corte"); // de otra organización: nunca se toca
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(inArray(schema.organization.id, [org, otra]));
  });

  it("lista cada categoría una vez (sin distinguir mayúsculas) con su conteo, y los servicios sin categoría", async () => {
    await colores.setCategoryColor(org, { name: "Barba", colorHex: "#1D4ED8", colorMode: "soft" });
    const r = await cats.listCategories(org);
    expect(r.uncategorized).toBe(1);
    expect(r.categories.map((c) => [c.name, c.services, c.active, c.colorHex])).toEqual([
      ["Barba", 1, 1, "#1D4ED8"],
      ["Corte", 2, 1, null],
    ]);
  });

  it("crear: queda vacía con su color; rechaza repetidas y colores inválidos", async () => {
    await cats.createCategory(org, { name: "  Color   y tinte ", colorHex: "#047857", colorMode: "soft" });
    const r = await cats.listCategories(org);
    expect(r.categories.find((c) => c.name === "Color y tinte")).toMatchObject({ services: 0, colorHex: "#047857" });
    await expect(cats.createCategory(org, { name: "corte", colorHex: "#047857", colorMode: "soft" })).rejects.toMatchObject({ code: "category_exists" });
    await expect(cats.createCategory(org, { name: "Nueva", colorHex: "azul", colorMode: "soft" })).rejects.toMatchObject({ code: "invalid" });
    await expect(cats.createCategory(org, { name: "   ", colorHex: "#047857", colorMode: "soft" })).rejects.toMatchObject({ code: "invalid" });
    await expect(cats.createCategory(org, { name: "x".repeat(61), colorHex: "#047857", colorMode: "soft" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("renombrar: cambia todos sus servicios (activos o no) y mueve su color; no toca a otra organización", async () => {
    const r = await cats.renameCategory(org, "Barba", "Barbería");
    expect(r).toEqual({ moved: 1, merged: false });
    expect(await categoriaDe("c")).toBe("Barbería");
    const lista = await cats.listCategories(org);
    expect(lista.categories.find((c) => c.name === "Barbería")).toMatchObject({ services: 1, colorHex: "#1D4ED8" });
    expect(lista.categories.some((c) => c.name === "Barba")).toBe(false);

    const c = await cats.renameCategory(org, "Corte", "Corte clásico");
    expect(c.moved).toBe(2);
    expect(await categoriaDe("a")).toBe("Corte clásico");
    expect(await categoriaDe("b")).toBe("Corte clásico");
    expect(await categoriaDe("x")).toBe("Corte"); // la ajena, intacta
    expect((await cats.listCategories(otra)).categories.map((x) => x.name)).toEqual(["Corte"]);
  });

  it("renombrar solo la ortografía (mayúsculas) también funciona y conserva el color", async () => {
    await cats.renameCategory(org, "Barbería", "BARBERÍA");
    expect(await categoriaDe("c")).toBe("BARBERÍA");
    expect((await cats.listCategories(org)).categories.find((c) => c.name === "BARBERÍA")?.colorHex).toBe("#1D4ED8");
    await cats.renameCategory(org, "BARBERÍA", "Barbería");
  });

  it("unir: renombrar a una categoría que ya existe junta las dos y manda el color de la que ya estaba", async () => {
    const r = await cats.renameCategory(org, "Corte clásico", "barbería");
    expect(r).toEqual({ moved: 2, merged: true });
    // todos quedan con el nombre de la categoría que ya existía
    expect(await categoriaDe("a")).toBe("Barbería");
    expect(await categoriaDe("b")).toBe("Barbería");
    const lista = await cats.listCategories(org);
    expect(lista.categories.find((c) => c.name === "Barbería")).toMatchObject({ services: 3, colorHex: "#1D4ED8" });
    expect(lista.categories.some((c) => c.name === "Corte clásico")).toBe(false);
    const colorRows = await db.select().from(schema.serviceCategoryColor).where(eq(schema.serviceCategoryColor.organizationId, org));
    expect(colorRows.map((c) => c.nameKey).sort()).toEqual(["barbería", "color y tinte"]);
  });

  it("renombrar una categoría que no existe da 404", async () => {
    await expect(cats.renameCategory(org, "Fantasma", "Otra")).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("eliminar: los servicios quedan sin categoría (no se borran), se quita el color y la ajena no se toca", async () => {
    const r = await cats.deleteCategory(org, "barbería");
    expect(r.affected).toBe(3);
    expect(await categoriaDe("a")).toBeNull();
    expect(await categoriaDe("c")).toBeNull();
    const servicios = await db.select().from(schema.service).where(eq(schema.service.organizationId, org));
    expect(servicios).toHaveLength(4); // ninguno se borró
    const lista = await cats.listCategories(org);
    expect(lista.categories.map((c) => c.name)).toEqual(["Color y tinte"]);
    expect(lista.uncategorized).toBe(4);
    expect(await categoriaDe("x")).toBe("Corte");
    // eliminar una vacía (solo con color) también sirve
    expect((await cats.deleteCategory(org, "Color y tinte")).affected).toBe(0);
    await expect(cats.deleteCategory(org, "Color y tinte")).rejects.toMatchObject({ code: "not_found" });
  });
});
