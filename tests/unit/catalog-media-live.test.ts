import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * 0106 contra PostgreSQL REAL (`pnpm test:db`): la base misma protege la galería de servicios y ofertas (tope de
 * 6, sin repetidos, sin cruzar negocios, cascada al borrar) y el ritmo del agente (columnas opcionales con rango).
 * `usosDeMedio` cuenta las galerías (sin los servicios archivados). Crea y borra sus propias organizaciones.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

/** El SQLSTATE de un error de Postgres (Drizzle lo envuelve en `cause`). */
async function pgCode(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
}
const CHECK = "23514";
const UNIQUE = "23505";
const FK = "23503";

describe.skipIf(!live)("galería de servicios y ofertas, y ritmo del agente (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let medios: typeof import("@/server/medios/store");
  let pacing: typeof import("@/lib/agent/pacing");

  const tag = Date.now().toString(36);
  const A = `org_gal_a_${tag}`;
  const B = `org_gal_b_${tag}`;
  const SRV = `srv_gal_${tag}`;
  const SRV_ARCH = `srv_gal_arch_${tag}`;
  const SRV_B = `srv_gal_b_${tag}`;
  const CMB = `cmb_gal_${tag}`;
  const mediaA = Array.from({ length: 8 }, (_, i) => `med_gal_${tag}_${i}`);
  const MED_B = `med_gal_b_${tag}`;

  const media = (id: string, organizationId: string) => ({
    id,
    organizationId,
    name: `${id}.jpg`,
    kind: "image" as const,
    mimeType: "image/jpeg",
    sizeBytes: 1000,
    source: "upload" as const,
  });

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    medios = await import("@/server/medios/store");
    pacing = await import("@/lib/agent/pacing");

    await db.insert(schema.organization).values([
      { id: A, name: `Galería A ${tag}`, slug: `gal-a-${tag}` },
      { id: B, name: `Galería B ${tag}`, slug: `gal-b-${tag}` },
    ]);
    await db.insert(schema.service).values([
      { id: SRV, organizationId: A, name: "Corte", priceCents: 3000 },
      { id: SRV_ARCH, organizationId: A, name: "Viejo", priceCents: 3000, active: false, deletedAt: new Date() },
      { id: SRV_B, organizationId: B, name: "Corte B", priceCents: 3000 },
    ]);
    await db.insert(schema.combo).values({ id: CMB, organizationId: A, name: "Oferta Fresh", description: "", priceCents: 5000 });
    await db.insert(schema.mediaLibraryItem).values([...mediaA.map((id) => media(id, A)), media(MED_B, B)]);
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, A));
    await db.delete(schema.organization).where(eq(schema.organization.id, B));
  });

  const link = (serviceId: string, mediaId: string, sortOrder: number, organizationId = A) =>
    db.insert(schema.serviceMedia).values({ organizationId, serviceId, mediaId, sortOrder });

  const galleryOf = (serviceId: string) =>
    db.select().from(schema.serviceMedia).where(eq(schema.serviceMedia.serviceId, serviceId));

  it("caben 6; el 7.º no entra (ni en la posición 6 ni en una ocupada)", async () => {
    for (let i = 0; i < 6; i++) await link(SRV, mediaA[i]!, i);
    expect(await galleryOf(SRV)).toHaveLength(6);
    expect(await pgCode(link(SRV, mediaA[6]!, 6))).toBe(CHECK);
    expect(await pgCode(link(SRV, mediaA[6]!, 0))).toBe(UNIQUE);
    expect(await pgCode(link(SRV, mediaA[6]!, -1))).toBe(CHECK);
    expect(await galleryOf(SRV)).toHaveLength(6);
  });

  it("el mismo archivo no se repite en una galería", async () => {
    await db.delete(schema.serviceMedia).where(eq(schema.serviceMedia.mediaId, mediaA[5]!));
    expect(await pgCode(link(SRV, mediaA[0]!, 5))).toBe(UNIQUE);
  });

  it("no se cruzan negocios: ni el medio ni el servicio de otro", async () => {
    // Servicio de A con el medio de B.
    expect(await pgCode(link(SRV, MED_B, 5))).toBe(FK);
    // Fila «de B» que apunta al servicio de A.
    expect(await pgCode(link(SRV, MED_B, 5, B))).toBe(FK);
    // Servicio de B con un medio de A.
    expect(await pgCode(link(SRV_B, mediaA[7]!, 0, B))).toBe(FK);
    // Oferta de A con el medio de B.
    expect(
      await pgCode(db.insert(schema.comboMedia).values({ organizationId: A, comboId: CMB, mediaId: MED_B, sortOrder: 0 }))
    ).toBe(FK);
  });

  it("usosDeMedio cuenta la galería (sin servicios archivados) y borrar el medio da in_use", async () => {
    await db.insert(schema.comboMedia).values({ organizationId: A, comboId: CMB, mediaId: mediaA[0]!, sortOrder: 0 });
    const usos = await medios.usosDeMedio(A, mediaA[0]!);
    expect(usos).toEqual(
      expect.arrayContaining([
        { tipo: "servicio", id: SRV, nombre: "Corte", detalle: "galería" },
        { tipo: "combo", id: CMB, nombre: "Oferta Fresh", detalle: "galería" },
      ])
    );
    await expect(
      medios.borrarMedio({ organizationId: A, userId: "u_x", puedeAdministrar: true, id: mediaA[0]! })
    ).rejects.toMatchObject({ code: "in_use" });

    // Un servicio archivado no cuenta como uso.
    await link(SRV_ARCH, mediaA[7]!, 0);
    expect(await medios.usosDeMedio(A, mediaA[7]!)).toEqual([]);
    // Otro negocio no ve los usos de A.
    expect(await medios.usosDeMedio(B, mediaA[0]!)).toEqual([]);
  });

  it("cascada: borrar el medio, la oferta o el servicio quita sus enlaces", async () => {
    await db.delete(schema.mediaLibraryItem).where(eq(schema.mediaLibraryItem.id, mediaA[1]!));
    expect((await galleryOf(SRV)).map((r) => r.mediaId)).not.toContain(mediaA[1]);

    await db.delete(schema.combo).where(eq(schema.combo.id, CMB));
    expect(await db.select().from(schema.comboMedia).where(eq(schema.comboMedia.comboId, CMB))).toEqual([]);

    expect((await galleryOf(SRV)).length).toBeGreaterThan(0);
    await db.delete(schema.service).where(eq(schema.service.id, SRV));
    expect(await galleryOf(SRV)).toEqual([]);
  });

  it("ritmo: columnas opcionales con rango; sin valores, el entorno", async () => {
    const id = `ap_gal_${tag}`;
    await db.insert(schema.agentProfile).values({ id, organizationId: A });
    const [row] = await db.select().from(schema.agentProfile).where(eq(schema.agentProfile.id, id));
    expect(row).toMatchObject({ replyCoalesceMs: null, replyPartPauseMs: null, typingIndicator: null });
    expect(pacing.resolveAgentPacing(row, { AGENT_COALESCE_MS: 6000 })).toEqual({
      coalesceMs: 6000,
      partPauseMs: 0,
      typingIndicator: false,
    });

    const where = eq(schema.agentProfile.id, id);
    expect(await pgCode(db.update(schema.agentProfile).set({ replyCoalesceMs: 20001 }).where(where))).toBe(CHECK);
    expect(await pgCode(db.update(schema.agentProfile).set({ replyPartPauseMs: 5001 }).where(where))).toBe(CHECK);
    expect(await pgCode(db.update(schema.agentProfile).set({ replyPartPauseMs: -1 }).where(where))).toBe(CHECK);

    await db.update(schema.agentProfile).set({ replyCoalesceMs: 2000, replyPartPauseMs: 1200, typingIndicator: true }).where(where);
    const [saved] = await db.select().from(schema.agentProfile).where(where);
    expect(pacing.resolveAgentPacing(saved, { AGENT_COALESCE_MS: 6000 })).toEqual({
      coalesceMs: 2000,
      partPauseMs: 1200,
      typingIndicator: true,
    });
  });
});
