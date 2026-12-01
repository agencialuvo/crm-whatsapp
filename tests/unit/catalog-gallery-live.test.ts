import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Etapa 2 (0106) contra PostgreSQL REAL (`pnpm test:db`): la galería del agente se guarda con el servicio u oferta en
 * la MISMA transacción (crear, reordenar, vaciar, omitir), los medios inválidos se rechazan con 422 y un código claro
 * (nunca 500) sin cambiar nada más, un servicio archivado da 404, dos guardados a la vez dejan una galería coherente y
 * los listados la devuelven en orden. Crea y borra sus propias organizaciones.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("galería del agente en Servicios y Ofertas (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let catalog: typeof import("@/server/business/catalog");

  const tag = Date.now().toString(36);
  const A = `org_galui_a_${tag}`;
  const B = `org_galui_b_${tag}`;
  // Ids con el formato real (`med_` + 20): los contratos lo exigen.
  let n = 0;
  const medId = () => `med_${(tag + "x".repeat(20)).slice(0, 14)}${String(n++).padStart(6, "0")}`;
  const IMG = Array.from({ length: 7 }, medId);
  const VIDEO_OPT = medId(); // video que se está optimizando: se acepta
  const AVIF = medId(); // imagen que WhatsApp no envía
  const PDF = medId();
  const PENDIENTE = medId();
  const AJENO = medId(); // de la organización B

  const base = (id: string, organizationId = A) => ({
    id,
    organizationId,
    name: `${id}.jpg`,
    kind: "image" as const,
    mimeType: "image/jpeg",
    sizeBytes: 1000,
    source: "upload" as const,
  });

  /** El SalonError que lanza la promesa (o falla si no lanza). */
  async function salonErr(p: Promise<unknown>): Promise<{ code: string; status: number }> {
    try {
      await p;
    } catch (err) {
      return err as { code: string; status: number };
    }
    throw new Error("se esperaba un error");
  }

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    catalog = await import("@/server/business/catalog");

    await db.insert(schema.organization).values([
      { id: A, name: `Galería UI A ${tag}`, slug: `galui-a-${tag}` },
      { id: B, name: `Galería UI B ${tag}`, slug: `galui-b-${tag}` },
    ]);
    await db.insert(schema.mediaLibraryItem).values([
      ...IMG.map((id) => base(id)),
      {
        ...base(VIDEO_OPT),
        name: "clip.mov",
        kind: "video" as const,
        mimeType: "video/quicktime",
        sizeBytes: 40 * 1024 * 1024,
        variantStatus: "processing" as const,
      },
      { ...base(AVIF), name: "foto.avif", mimeType: "image/avif" },
      { ...base(PDF), name: "carta.pdf", kind: "document" as const, mimeType: "application/pdf" },
      { ...base(PENDIENTE), status: "pending" as const },
      base(AJENO, B),
    ]);
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, A));
    await db.delete(schema.organization).where(eq(schema.organization.id, B));
  });

  const ids = (g: { mediaId: string }[]) => g.map((x) => x.mediaId);

  it("crear con galería, reordenar, omitir (no toca) y vaciar", async () => {
    const created = await catalog.createService(A, {
      name: "Corte",
      priceCents: 3000,
      galleryMediaIds: [IMG[0]!, IMG[1]!, VIDEO_OPT],
    });
    expect(ids(created.gallery)).toEqual([IMG[0], IMG[1], VIDEO_OPT]);
    expect(created.gallery[2]).toMatchObject({ tipo: "video", envio: "optimizando", noEnviable: false });

    const reordered = await catalog.updateService(A, created.id, { galleryMediaIds: [VIDEO_OPT, IMG[0]!] });
    expect(ids(reordered.gallery)).toEqual([VIDEO_OPT, IMG[0]]);
    const rows = await db.select().from(schema.serviceMedia).where(eq(schema.serviceMedia.serviceId, created.id));
    expect(rows.map((r) => r.sortOrder).sort()).toEqual([0, 1]);

    // Sin `galleryMediaIds`: otro campo cambia y la galería queda igual.
    const renamed = await catalog.updateService(A, created.id, { name: "Corte clásico" });
    expect(renamed.name).toBe("Corte clásico");
    expect(ids(renamed.gallery)).toEqual([VIDEO_OPT, IMG[0]]);

    const emptied = await catalog.updateService(A, created.id, { galleryMediaIds: [] });
    expect(emptied.gallery).toEqual([]);
    // La portada es aparte: nunca la tocó.
    expect(emptied.imageMediaId).toBeNull();
  });

  it("ofertas: crear, reordenar y vaciar igual", async () => {
    const combo = await catalog.createCombo(A, { name: "Oferta Fresh", priceCents: 5000, galleryMediaIds: [IMG[2]!, IMG[3]!] });
    expect(ids(combo.gallery)).toEqual([IMG[2], IMG[3]]);
    const swapped = await catalog.updateCombo(A, combo.id, { galleryMediaIds: [IMG[3]!, IMG[2]!] });
    expect(ids(swapped.gallery)).toEqual([IMG[3], IMG[2]]);
    expect((await catalog.updateCombo(A, combo.id, { galleryMediaIds: [] })).gallery).toEqual([]);
  });

  it("rechazos con 422 y código claro, sin 500", async () => {
    const s = await catalog.createService(A, { name: "Barba", priceCents: 2000 });
    const cases: [string[], string][] = [
      [[AJENO], "gallery_media_not_found"],
      [[PDF], "gallery_media_invalid"],
      [[PENDIENTE], "gallery_media_invalid"],
      [[AVIF], "gallery_media_not_sendable"],
      [["med_noexisteeeeeeeeeeeee"], "gallery_media_not_found"],
    ];
    for (const [g, code] of cases) {
      const e = await salonErr(catalog.updateService(A, s.id, { galleryMediaIds: g }));
      expect(e).toMatchObject({ code, status: 422 });
    }
    // Más de 6 (si alguien se salta el esquema) también es 422.
    const seven = await salonErr(
      catalog.updateService(A, s.id, { galleryMediaIds: [...IMG] })
    );
    expect(seven).toMatchObject({ status: 422 });
  });

  it("atomicidad: si la galería no vale, nada del guardado cambia (ni se crea el servicio)", async () => {
    const s = await catalog.createService(A, { name: "Tinte", priceCents: 4000, galleryMediaIds: [IMG[4]!] });
    await salonErr(catalog.updateService(A, s.id, { name: "Tinte NUEVO", priceCents: 1, galleryMediaIds: [PDF] }));
    const [row] = await db.select().from(schema.service).where(eq(schema.service.id, s.id));
    expect(row).toMatchObject({ name: "Tinte", priceCents: 4000 });
    const [after] = (await catalog.listServices(A)).filter((x) => x.id === s.id);
    expect(ids(after!.gallery)).toEqual([IMG[4]]);

    const before = (await catalog.listServices(A)).length;
    await salonErr(catalog.createService(A, { name: "No nace", priceCents: 100, galleryMediaIds: [AVIF] }));
    expect((await catalog.listServices(A)).length).toBe(before);
  });

  it("un medio que dejó de ser enviable se puede conservar, pero no agregar", async () => {
    const s = await catalog.createService(A, { name: "Peinado", priceCents: 2500 });
    // Ya estaba (se enlazó antes de dejar de ser enviable).
    await db.insert(schema.serviceMedia).values({ organizationId: A, serviceId: s.id, mediaId: AVIF, sortOrder: 0 });
    const kept = await catalog.updateService(A, s.id, { galleryMediaIds: [IMG[5]!, AVIF] });
    expect(ids(kept.gallery)).toEqual([IMG[5], AVIF]);
    expect(kept.gallery[1]).toMatchObject({ noEnviable: true });

    const other = await catalog.createService(A, { name: "Otro", priceCents: 2500 });
    expect(await salonErr(catalog.updateService(A, other.id, { galleryMediaIds: [AVIF] }))).toMatchObject({
      code: "gallery_media_not_sendable",
    });
  });

  it("servicio archivado → 404; oferta de otro negocio → 404", async () => {
    const s = await catalog.createService(A, { name: "Viejo", priceCents: 1000 });
    await db.update(schema.service).set({ deletedAt: new Date(), active: false }).where(eq(schema.service.id, s.id));
    expect(await salonErr(catalog.updateService(A, s.id, { galleryMediaIds: [IMG[0]!] }))).toMatchObject({
      code: "not_found",
      status: 404,
    });

    const combo = await catalog.createCombo(A, { name: "Solo de A", priceCents: 1000 });
    expect(await salonErr(catalog.updateCombo(B, combo.id, { galleryMediaIds: [AJENO] }))).toMatchObject({
      status: 404,
    });
  });

  it("dos guardados a la vez dejan una galería coherente (una de las dos, entera y en orden)", async () => {
    const s = await catalog.createService(A, { name: "Concurrente", priceCents: 1000 });
    const g1 = [IMG[0]!, IMG[1]!, IMG[2]!];
    const g2 = [IMG[3]!, IMG[4]!, IMG[5]!, IMG[6]!];
    await Promise.all([
      catalog.updateService(A, s.id, { galleryMediaIds: g1 }),
      catalog.updateService(A, s.id, { galleryMediaIds: g2 }),
    ]);
    const rows = await db.select().from(schema.serviceMedia).where(eq(schema.serviceMedia.serviceId, s.id));
    const final = rows.sort((a, b) => a.sortOrder - b.sortOrder);
    expect([g1, g2]).toContainEqual(final.map((r) => r.mediaId));
    expect(final.map((r) => r.sortOrder)).toEqual(final.map((_, i) => i));
  });

  it("los listados devuelven la galería en orden (y [] sin galería)", async () => {
    const s = await catalog.createService(A, { name: "Listado", priceCents: 1000, galleryMediaIds: [IMG[6]!, IMG[0]!] });
    const c = await catalog.createCombo(A, { name: "Listada", priceCents: 1000, galleryMediaIds: [IMG[1]!] });
    const services = await catalog.listServices(A);
    expect(ids(services.find((x) => x.id === s.id)!.gallery)).toEqual([IMG[6], IMG[0]]);
    expect(services.find((x) => x.name === "Barba")!.gallery).toEqual([]);
    const combos = await catalog.listCombos(A);
    expect(combos.find((x) => x.id === c.id)!.gallery).toEqual([
      expect.objectContaining({ mediaId: IMG[1], tipo: "image", ruta: `/api/medios/${IMG[1]}/archivo`, urlVariante: null }),
    ]);
    // Otro negocio no ve nada de A.
    expect(await catalog.listServices(B)).toEqual([]);
  });
});
