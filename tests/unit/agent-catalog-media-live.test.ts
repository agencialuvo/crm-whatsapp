import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Agente de IA contra PostgreSQL REAL (`pnpm test:db`): el índice del catálogo (sin archivados, inactivos ni «Otro»;
 * «Precio a consultar»; solo medios enviables en la cuenta de galería; solo el ítem del anuncio exclusivo), el envío
 * de la galería en el Laboratorio (sin tocar la API: filas con origen `ai` enlazadas al medio, sin repetir, con los
 * topes y sin ítems ajenos), el ritmo del negocio y que nada de esto toca montos, comisiones ni cierres de Caja.
 * Crea y borra sus propias organizaciones.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("índice del catálogo, galería del agente y ritmo (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let indexMod: typeof import("@/server/ai/catalog-index");
  let lib: typeof import("@/lib/agent/catalog-index");
  let gallery: typeof import("@/server/ai/gallery-send");
  let pacing: typeof import("@/server/ai/pacing");
  let pacer: typeof import("@/lib/agent/pacing");
  let sales: typeof import("@/server/business/sales-service");

  const tag = Date.now().toString(36);
  const A = `org_agm_a_${tag}`;
  const B = `org_agm_b_${tag}`;
  const S_CORTE = `srv_agm_corte_${tag}`;
  const S_VAR = `srv_agm_var_${tag}`;
  const S_OFF = `srv_agm_off_${tag}`;
  const S_ARCH = `srv_agm_arch_${tag}`;
  const S_OTRO = `srv_agm_otro_${tag}`;
  const S_B = `srv_agm_b_${tag}`;
  const C_PACK = `cmb_agm_${tag}`;
  const IMG = Array.from({ length: 5 }, (_, i) => `med_agm_${tag}_${i}`);
  const AVIF = `med_agm_avif_${tag}`;
  const VID_PROC = `med_agm_vid_${tag}`;
  const MED_B = `med_agm_b_${tag}`;
  const CONV = `cv_agm_${tag}`;
  const CONV2 = `cv_agm2_${tag}`;
  const STAFF = `stf_agm_${tag}`;

  const media = (id: string, organizationId = A) => ({
    id,
    organizationId,
    name: `${id}.jpg`,
    kind: "image" as const,
    mimeType: "image/jpeg",
    sizeBytes: 1000,
    source: "upload" as const,
  });

  beforeAll(async () => {
    process.env.SALON = "on";
    ({ eq, and } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    indexMod = await import("@/server/ai/catalog-index");
    lib = await import("@/lib/agent/catalog-index");
    gallery = await import("@/server/ai/gallery-send");
    pacing = await import("@/server/ai/pacing");
    pacer = await import("@/lib/agent/pacing");
    sales = await import("@/server/business/sales-service");

    await db.insert(schema.organization).values([
      { id: A, name: `Agente A ${tag}`, slug: `agm-a-${tag}` },
      { id: B, name: `Agente B ${tag}`, slug: `agm-b-${tag}` },
    ]);
    await db.insert(schema.service).values([
      { id: S_CORTE, organizationId: A, name: "Corte", priceCents: 2500, durationMinutes: 30 },
      { id: S_VAR, organizationId: A, name: "Asesoría a medida", priceCents: 0, priceMode: "variable" },
      { id: S_OFF, organizationId: A, name: "Apagado", priceCents: 1000, active: false },
      { id: S_ARCH, organizationId: A, name: "Viejo", priceCents: 1000, active: false, deletedAt: new Date() },
      { id: S_OTRO, organizationId: A, name: "Otro", priceCents: 0, isOther: true },
      { id: S_B, organizationId: B, name: "De otro negocio", priceCents: 1000 },
    ]);
    await db.insert(schema.combo).values({ id: C_PACK, organizationId: A, name: "Paquete", description: "", priceCents: 9000 });
    await db.insert(schema.staff).values({ id: STAFF, organizationId: A, name: "Ana", globalCommissionPercentage: 40 });
    await db.insert(schema.mediaLibraryItem).values([
      ...IMG.map((id) => media(id)),
      { ...media(AVIF), mimeType: "image/avif" },
      {
        ...media(VID_PROC),
        kind: "video" as const,
        mimeType: "video/quicktime",
        sizeBytes: 40 * 1024 * 1024,
        variantStatus: "processing" as const,
      },
      media(MED_B, B),
    ]);
    // Galería de «Corte»: 4 imágenes enviables + una AVIF y un video aún sin optimizar (no cuentan ni se envían).
    await db.insert(schema.serviceMedia).values(
      [IMG[0]!, AVIF, IMG[1]!, VID_PROC, IMG[2]!, IMG[3]!].map((mediaId, i) => ({
        organizationId: A,
        serviceId: S_CORTE,
        mediaId,
        sortOrder: i,
      }))
    );
    await db.insert(schema.comboMedia).values({ organizationId: A, comboId: C_PACK, mediaId: IMG[4]!, sortOrder: 0 });
    await db.insert(schema.serviceMedia).values({ organizationId: B, serviceId: S_B, mediaId: MED_B, sortOrder: 0 });

    await db.insert(schema.contact).values([
      { id: `ct_agm_${tag}`, organizationId: A, name: "Cliente", waIdentity: `agm-${tag}` },
      { id: `ct_agm2_${tag}`, organizationId: A, name: "Cliente 2", waIdentity: `agm2-${tag}` },
    ]);
    await db.insert(schema.conversation).values([
      { id: CONV, organizationId: A, contactId: `ct_agm_${tag}`, isTest: true },
      { id: CONV2, organizationId: A, contactId: `ct_agm2_${tag}`, isTest: true },
    ]);
    // Carga muchos módulos (catálogo, ventas, medios): con la máquina ocupada pasa de los 10 s por defecto.
  }, 30_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.serviceSale).where(eq(schema.serviceSale.organizationId, A));
    await db.delete(schema.organization).where(eq(schema.organization.id, A));
    await db.delete(schema.organization).where(eq(schema.organization.id, B));
  });

  const convRow = async (id: string) => (await db.select().from(schema.conversation).where(eq(schema.conversation.id, id)))[0]!;
  const sentMedia = async (conversationId: string) =>
    db
      .select({ origin: schema.message.origin, type: schema.message.type, aiGenerated: schema.message.aiGenerated, libraryItemId: schema.mediaAsset.libraryItemId })
      .from(schema.message)
      .innerJoin(schema.mediaAsset, eq(schema.mediaAsset.id, schema.message.mediaAssetId))
      .where(and(eq(schema.message.conversationId, conversationId), eq(schema.message.direction, "out")));
  const noPause = () => pacer.createPacer(0, { skip: true });

  it("índice: activos, sin archivados, inactivos ni «Otro»; precio variable a consultar; galería = solo enviables", async () => {
    const index = await indexMod.loadCatalogIndex(A);
    expect(index.items.map((i) => i.name)).toEqual(["Asesoría a medida", "Corte", "Paquete"]);
    const text = lib.renderCatalogIndex(index);
    expect(text).toMatch(/s1: Asesoría a medida · Precio a consultar$/m);
    expect(text).toMatch(/s2: Corte · S\/\s?25\.00 · 30 min · 4 en galería$/m);
    expect(text).toMatch(/o1: Paquete \(oferta\) · S\/\s?90\.00 · 1 en galería$/m);
    expect(text).not.toMatch(/\bOtro\b|Viejo|Apagado|otro negocio/);
  });

  it("anuncio exclusivo: solo el ítem del anuncio", async () => {
    const only = await indexMod.loadCatalogIndex(A, { only: { kind: "combo", id: C_PACK } });
    expect(only.items.map((i) => i.id)).toEqual([C_PACK]);
    // El de otro negocio no aparece aunque se pida.
    expect((await indexMod.loadCatalogIndex(A, { only: { kind: "service", id: S_B } })).items).toEqual([]);
  });

  it("Laboratorio: envía en orden de galería, saltando lo no enviable, con origen ai y enlazado al medio; sin repetir", async () => {
    const item = { kind: "service" as const, id: S_CORTE, name: "Corte" };
    const conversation = await convRow(CONV);
    const r1 = await gallery.sendGalleryMedia({ conversation, item, count: 2, pacer: noPause() });
    expect(r1).toEqual({ sent: 2, outcome: "ok", reason: null });
    let rows = await sentMedia(CONV);
    expect(rows.map((r) => r.libraryItemId)).toEqual([IMG[0], IMG[1]]);
    expect(rows.every((r) => r.origin === "ai" && r.aiGenerated && r.type === "image")).toBe(true);

    // count 3 pide más de lo que queda sin repetir: salen solo los dos nuevos.
    const r2 = await gallery.sendGalleryMedia({ conversation, item, count: 3, pacer: noPause() });
    expect(r2.sent).toBe(2);
    rows = await sentMedia(CONV);
    expect(rows.map((r) => r.libraryItemId).sort()).toEqual([IMG[0], IMG[1], IMG[2], IMG[3]].sort());

    // Ya se envió todo lo enviable: nada nuevo.
    expect(await gallery.sendGalleryMedia({ conversation, item, count: 1, pacer: noPause() })).toMatchObject({
      sent: 0,
      reason: "nothing_new",
    });
  });

  it("topes: máximo 3 por turno y 10 por conversación en 24 h", async () => {
    // Otra conversación: 3 de golpe aunque haya más.
    const conversation = await convRow(CONV2);
    const item = { kind: "service" as const, id: S_CORTE, name: "Corte" };
    expect((await gallery.sendGalleryMedia({ conversation, item, count: 3, pacer: noPause() })).sent).toBe(3);

    // Con 10 medios del agente en 24 h, ya no sale ninguno (aunque haya uno sin enviar).
    const assets = Array.from({ length: 7 }, (_, i) => ({
      id: `mas_agm_${tag}_${i}`,
      organizationId: A,
      kind: "image" as const,
      mimeType: "image/jpeg",
      fileName: "x.jpg",
      fileSize: 1000,
      libraryItemId: IMG[4]!,
      fetchStatus: "available" as const,
    }));
    await db.insert(schema.mediaAsset).values(assets);
    await db.insert(schema.message).values(
      assets.map((a, i) => ({
        id: `msg_agm_${tag}_${i}`,
        organizationId: A,
        conversationId: CONV2,
        direction: "out" as const,
        type: "image" as const,
        mediaAssetId: a.id,
        status: "sent" as const,
        aiGenerated: true,
        origin: "ai" as const,
      }))
    );
    expect(await gallery.sendGalleryMedia({ conversation, item, count: 1, pacer: noPause() })).toMatchObject({
      sent: 0,
      reason: "conversation_cap",
    });
  });

  it("un ítem de otro negocio no envía nada", async () => {
    const conversation = await convRow(CONV);
    const before = (await sentMedia(CONV)).length;
    const r = await gallery.sendGalleryMedia({
      conversation,
      item: { kind: "service", id: S_B, name: "De otro negocio" },
      count: 3,
      pacer: noPause(),
    });
    expect(r).toMatchObject({ sent: 0, reason: "no_gallery" });
    expect((await sentMedia(CONV)).length).toBe(before);
  });

  it("ritmo del negocio: sin perfil, el entorno; con valores, los del negocio (caché de 30 s)", async () => {
    pacing.clearAgentPacingCache();
    expect(await pacing.loadAgentPacing(A)).toEqual(pacer.resolveAgentPacing(null, pacing.pacingEnv()));

    await db.insert(schema.agentProfile).values({
      id: `ap_agm_${tag}`,
      organizationId: A,
      replyCoalesceMs: 2500,
      replyPartPauseMs: 800,
      typingIndicator: true,
    });
    // Aún en caché: el cambio se nota al vencer (o al limpiarla).
    expect((await pacing.loadAgentPacing(A)).coalesceMs).toBe(pacing.pacingEnv().AGENT_COALESCE_MS);
    pacing.clearAgentPacingCache(A);
    expect(await pacing.loadAgentPacing(A)).toEqual({ coalesceMs: 2500, partPauseMs: 800, typingIndicator: true });
    // Otro negocio no hereda nada.
    expect((await pacing.loadAgentPacing(B)).partPauseMs).toBe(pacing.pacingEnv().AGENT_PART_PAUSE_MS ?? 0);
  });

  it("nada de esto toca montos, comisiones ni cierres de Caja", async () => {
    const { saleInputSchema } = await import("@/lib/salon/schemas");
    await sales.registerServiceSale(
      A,
      saleInputSchema.parse({
        paymentMethod: "efectivo",
        customerName: "Mostrador",
        amountCents: 2500,
        serviceId: S_CORTE,
        staffId: STAFF,
      })
    );
    const snapshot = async () => ({
      sales: await db
        .select({
          id: schema.serviceSale.id,
          amountCents: schema.serviceSale.amountCents,
          staffCommissionCents: schema.serviceSale.staffCommissionCents,
          businessNetCents: schema.serviceSale.businessNetCents,
        })
        .from(schema.serviceSale)
        .where(eq(schema.serviceSale.organizationId, A)),
      shifts: await db.select().from(schema.cashRegisterShift).where(eq(schema.cashRegisterShift.organizationId, A)),
    });
    const before = await snapshot();
    expect(before.sales).toHaveLength(1);
    expect(before.sales[0]).toMatchObject({ amountCents: 2500, staffCommissionCents: 1000, businessNetCents: 1500 });

    await indexMod.loadCatalogIndex(A);
    await gallery.sendGalleryMedia({
      conversation: await convRow(CONV),
      item: { kind: "combo", id: C_PACK, name: "Paquete" },
      count: 1,
      pacer: noPause(),
    });
    expect(await snapshot()).toEqual(before);
  });
});
