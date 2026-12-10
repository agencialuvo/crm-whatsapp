import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Envío tardío de automatizaciones por anuncio, contra PostgreSQL REAL (`pnpm test:db`; se salta sin `RUN_DB_TESTS`).
 *  1. La ingesta persiste `conversation.lastInboundAt` cuando el mensaje trae anuncio (antes la escritura fallaba en
 *     silencio por el `Date` crudo dentro de `sql`) y el flujo por anuncio NO queda omitido como `window_closed`.
 *  2. La re-evaluación diferida (conjunto/campaña) no envía si una PERSONA ya contestó tras el mensaje del anuncio, y
 *     sí envía cuando solo contestó la IA o una automatización.
 * Crea una organización temporal y la borra al terminar.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("Anuncio: lastInboundAt y envío diferido contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let inArray: (typeof import("drizzle-orm"))["inArray"];
  let flows: typeof import("@/server/automation/flows");
  let schemas: typeof import("@/lib/automation-schemas");
  let attribution: typeof import("@/server/attribution/store");
  let catalog: typeof import("@/server/attribution/meta-ads/catalog");
  let ingest: typeof import("@/server/inbox/ingest");

  const uid = Date.now().toString(36);
  const org = `org_art${uid}`;
  let seq = 0;
  const created = { flows: [] as string[], contacts: [] as string[], convs: [] as string[] };

  const anuncio = (sourceId: string) => ({ sourceId, sourceType: "ad", sourceUrl: null, headline: "Promo", body: null, mediaType: null, ctwaClid: null, imageUrl: null, raw: {} });

  async function mkFlow(triggerConfig?: Record<string, unknown>) {
    const flow = await flows.createFlow(org, schemas.flowCreateSchema.parse({ name: `Tardío ${uid}${seq++}`, triggerType: "ad_referral", ...(triggerConfig ? { triggerConfig } : {}) }));
    created.flows.push(flow.id);
    // Primer paso de TEXTO LIBRE: es el que exige la ventana de 24 h.
    await flows.createStep(org, flow.id, schemas.stepCreateSchema.parse({ stepType: "send_whatsapp", config: { content: "Hola" }, positionY: 0 }));
    await flows.updateFlow(org, flow.id, { active: true });
    return flow;
  }
  const runsOf = (flowId: string, contactId: string) =>
    db.select().from(schema.automationRun).where(and(eq(schema.automationRun.flowId, flowId), eq(schema.automationRun.contactId, contactId)));
  const skipsOf = (flowId: string, contactId: string) =>
    db
      .select()
      .from(schema.automationExecutionLog)
      .where(and(eq(schema.automationExecutionLog.flowId, flowId), eq(schema.automationExecutionLog.contactId, contactId), eq(schema.automationExecutionLog.status, "skipped")));

  beforeAll(async () => {
    process.env.AUTOMATIONS = "on";
    process.env.ATRIBUCION = "on";
    ({ eq, and, inArray } = await import("drizzle-orm"));
    const l = await import("@/lib/db");
    db = l.getDb();
    schema = l.schema;
    flows = await import("@/server/automation/flows");
    schemas = await import("@/lib/automation-schemas");
    attribution = await import("@/server/attribution/store");
    catalog = await import("@/server/attribution/meta-ads/catalog");
    ingest = await import("@/server/inbox/ingest");
    await db.insert(schema.organization).values({ id: org, name: `Org Tardío ${uid}`, createdAt: new Date() });
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.automationFlow).where(inArray(schema.automationFlow.id, created.flows));
    await db.delete(schema.conversation).where(inArray(schema.conversation.id, created.convs));
    await db.delete(schema.contact).where(inArray(schema.contact.id, created.contacts));
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  }, 60_000);

  it("1. ingerir un mensaje con anuncio persiste lastInboundAt y el flujo no queda como window_closed", async () => {
    const f = await mkFlow({ sourceId: `AD1${uid}` });
    const n = seq++;
    const phone = `52155588${String(n).padStart(4, "0")}`;
    const ts = Math.floor(Date.now() / 1000) - 5;
    await ingest.ingestInboundMessage({
      organizationId: org,
      identity: { identity: phone, phone, waUserId: null, profileName: "Cliente Tardío" },
      waMessageId: `wamid.art${uid}${n}`,
      type: "text",
      text: "Hola, vi su anuncio",
      timestamp: String(ts),
      anuncio: anuncio(`AD1${uid}`),
    });
    const [contact] = await db.select().from(schema.contact).where(and(eq(schema.contact.organizationId, org), eq(schema.contact.waIdentity, phone)));
    expect(contact).toBeTruthy();
    created.contacts.push(contact!.id);
    const [conv] = await db.select().from(schema.conversation).where(eq(schema.conversation.contactId, contact!.id));
    created.convs.push(conv!.id);

    expect(conv!.lastInboundAt).toBeInstanceOf(Date);
    expect(Math.abs(conv!.lastInboundAt!.getTime() - ts * 1000)).toBeLessThan(2000);
    expect((await runsOf(f.id, contact!.id)).length).toBe(1);
    const skips = await skipsOf(f.id, contact!.id);
    expect(skips.filter((s) => (s.metadata as { reason?: string } | null)?.reason === "window_closed")).toEqual([]);
  });

  /** Una conversación con anuncio registrado ANTES de que el catálogo conozca su campaña (queda esperando). */
  async function esperandoCatalogo(tag: string) {
    const n = seq++;
    const adId = `${tag}${uid}`;
    const campaignId = `C${tag}${uid}`;
    const contactId = `ct_art${uid}${n}`;
    const conversationId = `cv_art${uid}${n}`;
    await db.insert(schema.contact).values({ id: contactId, organizationId: org, name: "Cliente", waIdentity: `art-${uid}${n}`, phone: `52155599${String(n).padStart(4, "0")}` });
    await db.insert(schema.conversation).values({ id: conversationId, organizationId: org, contactId, lastInboundAt: new Date() });
    created.contacts.push(contactId);
    created.convs.push(conversationId);
    // Lo que deja la ingesta con la cuenta conectada: el anuncio del cliente en cola (pendiente, sin sincronizar).
    await db.insert(schema.metaAd).values({
      id: `mad_art${uid}${seq++}`,
      organizationId: org,
      adId,
      adsetId: `S${tag}${uid}`,
      campaignId,
      status: "pending",
    });
    // La campaña ya está en el catálogo por OTRO anuncio (así se puede crear el flujo).
    await db.insert(schema.metaAd).values({
      id: `mad_art${uid}${seq++}`,
      organizationId: org,
      adId: `HERMANO${adId}`,
      adName: "Hermano",
      adsetId: `SH${tag}${uid}`,
      adsetName: "Conjunto hermano",
      campaignId,
      campaignName: "Campaña",
      effectiveStatus: "ACTIVE",
      status: "synced",
      syncedAt: new Date(),
      listedAt: new Date(),
    });
    const flow = await mkFlow({ campaignId });
    await attribution.registrarAnuncioDeOrigen({ organizationId: org, contactId, conversationId, anuncio: anuncio(adId) });
    expect((await runsOf(flow.id, contactId)).length).toBe(0); // aún sin jerarquía
    const node = { adId, adName: `Anuncio ${adId}`, adsetId: `S${tag}${uid}`, adsetName: "Conjunto", campaignId, campaignName: "Campaña", effectiveStatus: "ACTIVE" };
    return { flow, contactId, conversationId, node };
  }

  async function responder(conversationId: string, over: { origin: "operator" | "manual" | "template" | "ai" | "automation"; aiGenerated?: boolean; status?: "sent" | "failed" }) {
    await db.insert(schema.message).values({
      id: `msg_art${uid}${seq++}`,
      organizationId: org,
      conversationId,
      direction: "out",
      type: "text",
      text: "respuesta",
      status: over.status ?? "sent",
      origin: over.origin,
      aiGenerated: over.aiGenerated ?? false,
      createdAt: new Date(Date.now() + 1000),
    });
  }

  it("2. una persona respondió tras el anuncio: el envío diferido NO sale", async () => {
    const t = await esperandoCatalogo("H");
    await responder(t.conversationId, { origin: "operator" });
    await catalog.markSynced(org, [t.node], new Date());
    expect((await runsOf(t.flow.id, t.contactId)).length).toBe(0);
  });

  it("3. un eco del teléfono (manual) también cuenta como persona", async () => {
    const t = await esperandoCatalogo("M");
    await responder(t.conversationId, { origin: "manual" });
    await catalog.markSynced(org, [t.node], new Date());
    expect((await runsOf(t.flow.id, t.contactId)).length).toBe(0);
  });

  it("4. solo contestó la IA: no frena", async () => {
    const t = await esperandoCatalogo("I");
    await responder(t.conversationId, { origin: "ai", aiGenerated: true });
    await catalog.markSynced(org, [t.node], new Date());
    expect((await runsOf(t.flow.id, t.contactId)).length).toBe(1);
  });

  it("5. solo salió una automatización: no frena", async () => {
    const t = await esperandoCatalogo("A");
    await responder(t.conversationId, { origin: "automation" });
    await catalog.markSynced(org, [t.node], new Date());
    expect((await runsOf(t.flow.id, t.contactId)).length).toBe(1);
  });

  it("6. un envío de persona que falló no cuenta como respuesta", async () => {
    const t = await esperandoCatalogo("F");
    await responder(t.conversationId, { origin: "operator", status: "failed" });
    await catalog.markSynced(org, [t.node], new Date());
    expect((await runsOf(t.flow.id, t.contactId)).length).toBe(1);
  });

  it("7. sin ninguna respuesta el diferido sigue funcionando como siempre", async () => {
    const t = await esperandoCatalogo("N");
    await catalog.markSynced(org, [t.node], new Date());
    expect((await runsOf(t.flow.id, t.contactId)).length).toBe(1);
  });
});
