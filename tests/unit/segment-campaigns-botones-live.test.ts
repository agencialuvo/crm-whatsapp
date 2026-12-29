import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Campañas de segmento con la plantilla de 2 botones («Sí, agendar» / «No por ahora») contra PostgreSQL REAL
 * (`pnpm test:db`): lo que tocan las personas entra por la ingesta real (`ingestInboundMessage`), se anota en la
 * campaña, «No por ahora» frena la siguiente y el embudo mide envío, entrega, lectura, botón y conversión.
 *
 * Crea sus propias organizaciones y las borra al final. No envía nada: el encolado real solo deja filas en la cola
 * (el worker del motor no corre aquí) y el estado de los mensajes se simula escribiéndolo.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("campañas con botones y medición, contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let camp: typeof import("@/server/segments/campanas");
  let metricas: typeof import("@/server/segments/metricas");
  let ingest: typeof import("@/server/inbox/ingest");

  const tag = Date.now().toString(36);
  const org = `org_bt${tag}`;
  const otra = `org_bu${tag}`;
  const S1 = `srv_bt${tag}`;
  const TPL = `tpl_bt${tag}`;
  const FLUJO = `aut_bt${tag}`;
  const STEP = `stp_bt${tag}`;
  const ct = (c: string) => `ct_${c}${tag}`;
  const clave = (id: string) => id.replace(tag, "").replace("ct_", "");
  const hace = (h: number) => new Date(Date.now() - h * 3_600_000);
  const phoneDe = (k: string) => `5193${tag.replace(/\D/g, "").padEnd(3, "1").slice(0, 3)}${String(k.charCodeAt(0)).padStart(4, "0")}`;
  const ident = (k: string) => ({ identity: phoneDe(k), phone: phoneDe(k), waUserId: null, profileName: "Cliente" });
  let seq = 0;
  const encolados: string[] = [];

  const doble = (real = false): import("@/server/segments/campanas").CampanaDeps => ({
    ...(camp.dbCampanaDeps as import("@/server/segments/campanas").CampanaDeps),
    now: () => new Date(),
    notify: (async () => undefined) as never,
    enqueue: real
      ? camp.dbCampanaDeps.enqueue
      : async (i) => {
          encolados.push(i.contactId);
          return true;
        },
  });
  const filas = (campaignId: string) =>
    db.select().from(schema.segmentCampaignRecipient).where(eq(schema.segmentCampaignRecipient.campaignId, campaignId));
  const estados = async (campaignId: string) => {
    const out: Record<string, string> = {};
    for (const f of await filas(campaignId)) out[clave(f.contactId)] = f.reason ? `${f.status}:${f.reason}` : f.status;
    return out;
  };
  const respuestasDe = async (campaignId: string) => {
    const out: Record<string, string | null> = {};
    for (const f of await filas(campaignId)) out[clave(f.contactId)] = f.response;
    return out;
  };
  const toca = (k: string, buttonId: string, text: string) =>
    ingest.ingestInboundMessage({ organizationId: org, identity: ident(k), waMessageId: `wamid.bt${tag}${seq++}`, type: "text", text, buttonId, timestamp: String(Math.floor(Date.now() / 1000)) });

  async function contacto(k: string, opts: { baja?: boolean; organizationId?: string } = {}) {
    const o = opts.organizationId ?? org;
    await db.insert(schema.contact).values({
      id: ct(k),
      organizationId: o,
      waIdentity: phoneDe(k),
      phone: phoneDe(k),
      name: `Contacto ${k}`,
      optedOutAt: opts.baja ? new Date() : null,
    } as never);
    await db.insert(schema.conversation).values({ id: `cv_${k}${tag}`, organizationId: o, contactId: ct(k), lastInboundAt: hace(72) });
    if (o === org) await db.insert(schema.contactInterest).values({ id: `cin_${k}${tag}`, organizationId: o, contactId: ct(k), serviceId: S1, source: "agent" });
  }

  const nueva = (over: Record<string, unknown> = {}) =>
    camp.crearCampana(
      org,
      null,
      { nombre: "Seguimiento 72 h", flujoId: FLUJO, filtros: { servicioInteresId: S1 } as never, proposito: "seguimiento", exigirConsentimiento: false, maxDestinatarios: 500, loteTamano: 50, intervaloSegundos: 300, enfriamientoDias: 0, ...over } as never,
      doble()
    );

  let campanaId = "";

  beforeAll(async () => {
    process.env.AUTOMATIONS = "on";
    ({ eq, and } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    camp = await import("@/server/segments/campanas");
    metricas = await import("@/server/segments/metricas");
    ingest = await import("@/server/inbox/ingest");

    await db.insert(schema.organization).values([
      { id: org, name: `Botones campaña ${tag}` },
      { id: otra, name: `Botones otra ${tag}` },
    ]);
    await db.insert(schema.service).values({ id: S1, organizationId: org, name: "Barba", priceCents: 3000 });
    await db.insert(schema.template).values({
      id: TPL,
      organizationId: org,
      name: `seg72_${tag}`,
      language: "es",
      category: "UTILITY",
      body: "Hola {{1}}, ¿agendamos?",
      status: "approved",
      buttons: [{ text: "Sí, agendar" }, { text: "No por ahora" }] as never,
    });
    await db.insert(schema.automationFlow).values({ id: FLUJO, organizationId: org, name: FLUJO, triggerType: "manual" as never, active: true });
    await db.insert(schema.automationStep).values({ id: STEP, organizationId: org, flowId: FLUJO, stepType: "send_whatsapp", config: { templateId: TPL, variables: ["{{name}}"] }, positionY: 100 });

    // A pulsará «Sí», B «No», C no responde, D escribirá «sí» a mano, E pidió la baja, F es de la otra organización.
    for (const k of ["A", "B", "C", "D"]) await contacto(k);
    await contacto("E", { baja: true });
    await contacto("F", { organizationId: otra });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
    await db.delete(schema.organization).where(eq(schema.organization.id, otra));
  });

  it("se lanza con el motor real: queda una tarea por persona (el omitido por baja no tiene ninguna)", async () => {
    const c = await nueva();
    campanaId = c.id;
    await camp.accionDeCampana(org, c.id, "lanzar", doble(true));
    const cola = await db.select().from(schema.automationQueue).where(and(eq(schema.automationQueue.organizationId, org), eq(schema.automationQueue.dedupeKey, camp.campanaDedupeKey(c.id))));
    expect(cola.map((q) => clave(q.contactId ?? "")).sort()).toEqual(["A", "B", "C", "D"]);
    expect(await estados(c.id)).toMatchObject({ E: "omitido:opted_out", A: "encolado" });
  });

  it("el motor envió: cada mensaje queda con su estado (entregado, leído…) y la campaña lo concilia", async () => {
    const cola = await db.select().from(schema.automationQueue).where(and(eq(schema.automationQueue.organizationId, org), eq(schema.automationQueue.dedupeKey, camp.campanaDedupeKey(campanaId))));
    const estadoMsg: Record<string, "delivered" | "read" | "sent"> = { A: "delivered", B: "read", C: "sent", D: "delivered" };
    for (const q of cola) {
      const k = clave(q.contactId ?? "");
      const messageId = `msg_bt${k}${tag}`;
      await db.insert(schema.message).values({ id: messageId, organizationId: org, conversationId: `cv_${k}${tag}`, direction: "out", type: "template", text: "Hola", status: estadoMsg[k]!, origin: "automation" } as never);
      await db.insert(schema.automationExecutionLog).values({ id: `ael_bt${k}${tag}`, organizationId: org, flowId: FLUJO, stepId: STEP, contactId: q.contactId, queueId: q.id, status: "success", metadata: { messageId } } as never);
      await db.update(schema.automationQueue).set({ status: "completed" }).where(eq(schema.automationQueue.id, q.id));
    }
    await camp.conciliarCampana(org, campanaId, new Date());
    // La campaña salió hace 2 h: así «después del envío» tiene sentido en el reloj de la prueba.
    await db.update(schema.segmentCampaignRecipient).set({ resolvedAt: hace(2) }).where(eq(schema.segmentCampaignRecipient.campaignId, campanaId));
    expect(await estados(campanaId)).toMatchObject({ A: "enviado", B: "enviado", C: "enviado", D: "enviado", E: "omitido:opted_out" });
  });

  it("«Sí, agendar» y «No por ahora» entran por la ingesta real y quedan en la campaña; lo tecleado no cuenta", async () => {
    await toca("A", "seg_si", "Sí, agendar");
    await toca("B", "seg_no", "No por ahora");
    // D escribe «sí» a mano: es una conversación, no un botón.
    await ingest.ingestInboundMessage({ organizationId: org, identity: ident("D"), waMessageId: `wamid.bt${tag}${seq++}`, type: "text", text: "sí, agendar", timestamp: String(Math.floor(Date.now() / 1000)) });
    expect(await respuestasDe(campanaId)).toMatchObject({ A: "si", B: "no", C: null, D: null });

    // «No por ahora» NO es una baja.
    const [b] = await db.select().from(schema.contact).where(eq(schema.contact.id, ct("B")));
    expect(b!.optedOutAt).toBeNull();
  });

  it("el primer botón manda: tocar el otro después, o tocar dos veces, no cambia ni duplica", async () => {
    await toca("A", "seg_no", "No por ahora");
    await toca("B", "seg_no", "No por ahora");
    expect(await respuestasDe(campanaId)).toMatchObject({ A: "si", B: "no" });
  });

  it("un botón de una plantilla enviada sin payload (Meta devuelve el rótulo) también se reconoce", async () => {
    await toca("C", "Sí, agendar", "Sí, agendar");
    expect((await respuestasDe(campanaId)).C).toBe("si");
    // Se deja sin respuesta de nuevo para la medición de abajo.
    await db.update(schema.segmentCampaignRecipient).set({ response: null, respondedAt: null }).where(and(eq(schema.segmentCampaignRecipient.campaignId, campanaId), eq(schema.segmentCampaignRecipient.contactId, ct("C"))));
  });

  it("aislamiento: el botón de alguien de otra organización o sin campaña reciente no toca esta campaña", async () => {
    await ingest.ingestInboundMessage({ organizationId: otra, identity: ident("F"), waMessageId: `wamid.bt${tag}${seq++}`, type: "text", text: "Sí, agendar", buttonId: "seg_si", timestamp: String(Math.floor(Date.now() / 1000)) });
    expect(await respuestasDe(campanaId)).toMatchObject({ A: "si", B: "no", C: null, D: null });
    // Una campaña de hace 20 días ya no es «la última a la que respondió».
    await db.update(schema.segmentCampaignRecipient).set({ resolvedAt: hace(24 * 20) }).where(and(eq(schema.segmentCampaignRecipient.campaignId, campanaId), eq(schema.segmentCampaignRecipient.contactId, ct("D"))));
    await toca("D", "seg_si", "Sí, agendar");
    expect((await respuestasDe(campanaId)).D).toBeNull();
    await db.update(schema.segmentCampaignRecipient).set({ resolvedAt: hace(2) }).where(and(eq(schema.segmentCampaignRecipient.campaignId, campanaId), eq(schema.segmentCampaignRecipient.contactId, ct("D"))));
  });

  it("con el texto personalizado («Reservar cita» / «Más adelante») se enruta y se mide por propósito, igual que con el de siempre", async () => {
    await toca("C", "seg_si", "Reservar cita");
    await toca("D", "seg_no", "Más adelante");
    expect(await respuestasDe(campanaId)).toMatchObject({ A: "si", B: "no", C: "si", D: "no" });
    const e = (await metricas.embudoDeCampana(org, campanaId))!;
    expect(e.respuestas).toMatchObject({ si: 2, no: 2 });
    // «Más adelante» tampoco es una baja.
    const [d] = await db.select().from(schema.contact).where(eq(schema.contact.id, ct("D")));
    expect(d!.optedOutAt).toBeNull();
    // Se dejan sin respuesta de nuevo para la medición de abajo.
    for (const k of ["C", "D"]) {
      await db.update(schema.segmentCampaignRecipient).set({ response: null, respondedAt: null }).where(and(eq(schema.segmentCampaignRecipient.campaignId, campanaId), eq(schema.segmentCampaignRecipient.contactId, ct(k))));
    }
  });

  it("medición de punta a punta: envío, entrega, lectura, botón y conversión (agendó / pagó)", async () => {
    // Después del envío: A agenda; C paga en Caja.
    await db.insert(schema.booking).values({ id: `bk_A${tag}`, organizationId: org, contactId: ct("A"), status: "agendada", scheduledAt: hace(-48), durationMinutes: 30, serviceId: S1 });
    await db.insert(schema.serviceSale).values({ id: `sls_C${tag}`, organizationId: org, contactId: ct("C"), customerName: "Contacto C", serviceId: S1, amountCents: 3000, staffCommissionCents: 0, businessNetCents: 3000, paymentMethod: "efectivo" });
    // Una cita ANTERIOR al envío de D no cuenta como conversión de esta campaña.
    await db.insert(schema.booking).values({ id: `bk_D${tag}`, organizationId: org, contactId: ct("D"), status: "realizada", scheduledAt: hace(24 * 30), durationMinutes: 30, serviceId: S1, createdAt: hace(24 * 31) } as never);

    const e = (await metricas.embudoDeCampana(org, campanaId))!;
    expect(e.audiencia).toMatchObject({ coinciden: 5, listos: 4, excluidos: 1 });
    expect(e.enviados + 0).toBeGreaterThanOrEqual(4);
    expect(e).toMatchObject({ entregados: 3, leidos: 1, fallidos: 0, encolados: 0 });
    expect(e.respuestas).toEqual({ si: 1, no: 1, sinRespuesta: e.enviados - 2 });
    expect(e.conversion).toEqual({ agendaron: 1, pagaron: 1, agendaronTrasSi: 1 });
    expect(e.omitidos).toEqual([{ motivo: "opted_out", texto: "Pidió no recibir mensajes", cantidad: 1 }]);
  });

  it("la medición es de ESTA organización: una campaña ajena responde como si no existiera", async () => {
    expect(await metricas.embudoDeCampana(otra, campanaId)).toBeNull();
    expect(await metricas.embudoDeCampana(org, "scp_no_existe")).toBeNull();
  });

  it("«No por ahora» frena la siguiente campaña: B no recibe; los demás sí", async () => {
    encolados.length = 0;
    // La primera ya terminó; se cierra para que la nueva sea la única viva.
    await db.update(schema.segmentCampaign).set({ status: "completada" }).where(eq(schema.segmentCampaign.id, campanaId));
    const c2 = await nueva({ nombre: "Segundo seguimiento" });
    await camp.accionDeCampana(org, c2.id, "lanzar", doble());
    const e = await estados(c2.id);
    expect(e.B).toBe("omitido:declined_recently");
    expect(e.A).toBe("encolado");
    expect(e.C).toBe("encolado");
    expect(encolados.map(clave).sort()).toEqual(["A", "C", "D"]);

    // Y se lee en lenguaje de negocio en el embudo.
    const emb = (await metricas.embudoDeCampana(org, c2.id))!;
    expect(emb.omitidos).toEqual(expect.arrayContaining([{ motivo: "declined_recently", texto: "Respondió «No por ahora» hace poco", cantidad: 1 }]));
    await camp.accionDeCampana(org, c2.id, "cancelar", doble());
  });
});
