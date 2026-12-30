import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Ofertas armadas con servicios existentes (opcional) contra PostgreSQL REAL (`pnpm test:db`): crear con y sin servicios,
 * conservar el orden, editar (ausente no toca, `[]` quita), rechazar servicios ajenos o archivados, ocultar los archivados
 * y quitar el servicio de la oferta cuando se borra. Crea sus propias organizaciones y las borra al final.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("ofertas con servicios incluidos contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let inArray: (typeof import("drizzle-orm"))["inArray"];
  let catalog: typeof import("@/server/business/catalog");

  const tag = Date.now().toString(36);
  const org = `org_cs${tag}`;
  const otra = `org_cs2${tag}`;
  const sid = (x: string) => `srv_${x}${tag}`;

  async function servicio(x: string, organizationId: string, extra: Record<string, unknown> = {}) {
    await db.insert(schema.service).values({
      id: sid(x),
      organizationId,
      name: `Servicio ${x}`,
      priceCents: 1000,
      ...extra,
    });
  }
  const base = { name: "Oferta", priceCents: 5000, durationMinutes: null, keywordTrigger: null };

  beforeAll(async () => {
    ({ eq, inArray } = await import("drizzle-orm"));
    const l = await import("@/lib/db");
    db = l.getDb();
    schema = l.schema;
    catalog = await import("@/server/business/catalog");
    await db.insert(schema.organization).values([
      { id: org, name: `Ofertas ${tag}` },
      { id: otra, name: `Ofertas ajena ${tag}` },
    ]);
    await servicio("a", org);
    await servicio("b", org);
    await servicio("c", org);
    await servicio("z", org, { deletedAt: new Date(), active: false }); // archivado
    await servicio("x", otra); // de otra organización
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(inArray(schema.organization.id, [org, otra]));
  });

  it("una oferta sin servicios vale por sí sola (flexibilidad de crearla libre)", async () => {
    const c = await catalog.createCombo(org, { ...base, name: "Libre" });
    expect(c.serviceIds).toEqual([]);
    expect(c.priceCents).toBe(5000);
  });

  it("crea con servicios y los devuelve en el orden elegido, sin duplicados", async () => {
    const c = await catalog.createCombo(org, { ...base, name: "Armada", serviceIds: [sid("c"), sid("a")] });
    expect(c.serviceIds).toEqual([sid("c"), sid("a")]);
    const listada = (await catalog.listCombos(org)).find((x) => x.id === c.id)!;
    expect(listada.serviceIds).toEqual([sid("c"), sid("a")]);
  });

  it("editar: ausente no toca los servicios, una lista nueva los reemplaza y [] los quita", async () => {
    const c = await catalog.createCombo(org, { ...base, name: "Editable", serviceIds: [sid("a"), sid("b")] });
    const sinTocar = await catalog.updateCombo(org, c.id, { priceCents: 7000 });
    expect(sinTocar.serviceIds).toEqual([sid("a"), sid("b")]);
    expect(sinTocar.priceCents).toBe(7000);
    const nuevos = await catalog.updateCombo(org, c.id, { serviceIds: [sid("b"), sid("c")] });
    expect(nuevos.serviceIds).toEqual([sid("b"), sid("c")]);
    const vacio = await catalog.updateCombo(org, c.id, { serviceIds: [] });
    expect(vacio.serviceIds).toEqual([]);
    // el precio de la oferta es suyo, no la suma de los servicios
    expect(vacio.priceCents).toBe(7000);
  });

  it("rechaza un servicio de otra organización, uno inexistente o uno archivado", async () => {
    for (const ids of [[sid("x")], ["srv_no_existe"], [sid("z")]]) {
      await expect(catalog.createCombo(org, { ...base, name: "Mala", serviceIds: ids })).rejects.toMatchObject({
        code: "service_not_found",
        status: 422,
      });
    }
    const c = await catalog.createCombo(org, { ...base, name: "Para editar" });
    await expect(catalog.updateCombo(org, c.id, { serviceIds: [sid("x")] })).rejects.toMatchObject({ code: "service_not_found" });
  });

  it("un servicio archivado después deja de salir en la oferta, y uno borrado se quita de ella", async () => {
    const c = await catalog.createCombo(org, { ...base, name: "Con baja", serviceIds: [sid("a"), sid("b"), sid("c")] });
    await db.update(schema.service).set({ deletedAt: new Date(), active: false }).where(eq(schema.service.id, sid("b")));
    expect((await catalog.listCombos(org)).find((x) => x.id === c.id)!.serviceIds).toEqual([sid("a"), sid("c")]);
    await db.delete(schema.service).where(eq(schema.service.id, sid("c")));
    expect((await catalog.listCombos(org)).find((x) => x.id === c.id)!.serviceIds).toEqual([sid("a")]);
  });

  it("borrar la oferta borra sus servicios incluidos pero no los servicios", async () => {
    const c = await catalog.createCombo(org, { ...base, name: "Efímera", serviceIds: [sid("a")] });
    await catalog.deleteCombo(org, c.id);
    expect(await db.select().from(schema.comboService).where(eq(schema.comboService.comboId, c.id))).toHaveLength(0);
    expect(await db.select().from(schema.service).where(eq(schema.service.id, sid("a")))).toHaveLength(1);
  });
});
