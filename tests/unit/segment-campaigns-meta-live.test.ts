import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Segmentos (Paso 4) contra PostgreSQL REAL (`pnpm test:db`):
 *  - EQUIDAD de la cola: `claimDue` reparte por turnos entre organizaciones (una con miles de tareas no acapara).
 *  - REACCIÓN a Meta: 130429 frena el ritmo, 131048 y 131049 repetidos pausan la campaña y avisan, 131049 de una persona
 *    no cuenta como fallo, y reanudar no duplica envíos.
 *
 * Crea sus organizaciones y las borra al final (cascade). `claimDue` se llama con un reloj del año 2001 y filas de 2000:
 * así NO toca tareas vencidas de nadie más en la base. No envía nada a WhatsApp.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("Paso 4 contra Postgres: equidad de cola y reacción a Meta", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let camp: typeof import("@/server/segments/campanas");
  let queue: typeof import("@/server/automation/queue");

  const tag = Date.now().toString(36);
  const grande = `org_ea${tag}`;
  const chica = `org_eb${tag}`;
  const orgM = `org_em${tag}`;
  const S1 = `srv_em${tag}`;
  const TPL = `tpl_em${tag}`;
  const F_OK = `aut_em${tag}`;
  const ct = (c: string) => `ct_${c}${tag}`;

  let reloj = new Date();
  const avisos: string[] = [];
  const doble = (): import("@/server/segments/campanas").CampanaDeps => ({
    ...(camp.dbCampanaDeps as import("@/server/segments/campanas").CampanaDeps),
    now: () => reloj,
    notify: (async (_o: string, i: { title: string }) => {
      avisos.push(i.title);
    }) as never,
    enqueue: camp.dbCampanaDeps.enqueue, // cola real: se comprueba la fila
  });

  async function contacto(org: string, clave: string, n: number) {
    const phone = `5197${String(n).padStart(2, "0")}${tag.replace(/\D/g, "").padEnd(3, "1").slice(0, 3)}${String(clave.charCodeAt(0)).padStart(3, "0")}`;
    await db.insert(schema.contact).values({ id: ct(clave), organizationId: org, waIdentity: phone, phone, name: `C ${clave}` } as never);
    await db.insert(schema.conversation).values({ id: `cv_${clave}${tag}`, organizationId: org, contactId: ct(clave), lastInboundAt: new Date(Date.now() - 2 * 3_600_000) });
    return ct(clave);
  }
  async function flujo(org: string, id: string) {
    await db.insert(schema.automationFlow).values({ id, organizationId: org, name: id, triggerType: "manual", active: true });
    await db.insert(schema.automationStep).values({ id: `stp_${id}`, organizationId: org, flowId: id, stepType: "send_whatsapp", config: { templateId: TPL, variables: ["{{name}}"] }, positionY: 100 });
  }

  beforeAll(async () => {
    process.env.AUTOMATIONS = "on";
    ({ eq, and } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    camp = await import("@/server/segments/campanas");
    queue = await import("@/server/automation/queue");
    await db.insert(schema.organization).values([
      { id: grande, name: `Grande ${tag}` },
      { id: chica, name: `Chica ${tag}` },
      { id: orgM, name: `Meta ${tag}` },
    ]);
    await db.insert(schema.template).values({ id: TPL, organizationId: orgM, name: `t_${tag}`, language: "es", category: "UTILITY", body: "Hola {{1}}", status: "approved" });
    await db.insert(schema.service).values({ id: S1, organizationId: orgM, name: "Corte", priceCents: 3000 });
    await flujo(orgM, F_OK);
  });

  afterAll(async () => {
    if (!db) return;
    for (const o of [grande, chica, orgM]) await db.delete(schema.organization).where(eq(schema.organization.id, o));
  });

  it("equidad: una organización con muchas tareas no acapara la pasada", async () => {
    await flujo(grande, `aut_ga${tag}`);
    await flujo(chica, `aut_gb${tag}`);
    const filas: (typeof schema.automationQueue.$inferInsert)[] = [];
    for (let i = 0; i < 8; i++) {
      const c = await contacto(grande, `g${i}`, i);
      filas.push({ id: `que_ga${i}${tag}`, organizationId: grande, flowId: `aut_ga${tag}`, contactId: c, stepId: `stp_aut_ga${tag}`, status: "pending", scheduledFor: new Date(Date.UTC(2000, 0, 1, 0, i)) });
    }
    for (let i = 0; i < 2; i++) {
      const c = await contacto(chica, `h${i}`, 20 + i);
      // Más NUEVAS que todas las de la grande: sin equidad quedarían al final de la fila.
      filas.push({ id: `que_gb${i}${tag}`, organizationId: chica, flowId: `aut_gb${tag}`, contactId: c, stepId: `stp_aut_gb${tag}`, status: "pending", scheduledFor: new Date(Date.UTC(2000, 6, 1, 0, i)) });
    }
    await db.insert(schema.automationQueue).values(filas);

    const reloj2001 = new Date(Date.UTC(2001, 0, 1));
    const tomadas = await queue.claimDue(5, reloj2001);
    const porOrg = (o: string) => tomadas.filter((t) => t.organizationId === o).length;
    expect(tomadas).toHaveLength(5);
    expect(porOrg(chica)).toBe(2); // las dos de la chica salen en la primera pasada
    expect(porOrg(grande)).toBe(3);
    // Dentro de cada organización, la más antigua primero.
    expect(tomadas.filter((t) => t.organizationId === grande).map((t) => t.id).sort()).toEqual([`que_ga0${tag}`, `que_ga1${tag}`, `que_ga2${tag}`]);
    // Marcadas como tomadas y con un intento sumado.
    expect(tomadas.every((t) => t.status === "processing" && t.attempts === 1)).toBe(true);
    // Una segunda pasada no repite las ya tomadas.
    const otra = await queue.claimDue(10, reloj2001);
    expect(otra).toHaveLength(5);
    expect(otra.every((t) => t.organizationId === grande)).toBe(true);
    expect(new Set([...tomadas, ...otra].map((t) => t.id)).size).toBe(10);
  });

  /* ─── Reacción a Meta ─── */

  async function arrancar(clave: string[], opts: { lote?: number } = {}) {
    const d = doble();
    for (const c of clave) await contacto(orgM, c, 40 + clave.indexOf(c));
    for (const c of clave) await db.insert(schema.contactInterest).values({ id: `cin_${c}${tag}`, organizationId: orgM, contactId: ct(c), serviceId: S1, source: "agent" });
    const c = await camp.crearCampana(
      orgM,
      null,
      { nombre: "Meta", flujoId: F_OK, filtros: { servicioInteresId: S1 } as never, proposito: "seguimiento", exigirConsentimiento: false, maxDestinatarios: 50, loteTamano: opts.lote ?? 3, intervaloSegundos: 300 } as never,
      d
    );
    reloj = new Date();
    await camp.accionDeCampana(orgM, c.id, "lanzar", d); // primer lote
    return { c, d };
  }
  const tareas = (id: string) =>
    db.select().from(schema.automationQueue).where(and(eq(schema.automationQueue.organizationId, orgM), eq(schema.automationQueue.dedupeKey, camp.campanaDedupeKey(id))));
  const marcar = (id: string, error: string, status: "failed" | "pending" = "failed", n = 99) =>
    tareas(id).then(async (ts) => {
      for (const t of ts.slice(0, n)) await db.update(schema.automationQueue).set({ status, error }).where(eq(schema.automationQueue.id, t.id));
      return Math.min(ts.length, n);
    });

  it("130429: frena el próximo lote (no pausa), avisa y lo ya encolado sigue reintentándose", async () => {
    avisos.length = 0;
    const { c, d } = await arrancar(["m1", "m2", "m3", "m4", "m5", "m6"]);
    expect((await tareas(c.id)).length).toBe(3);
    await marcar(c.id, "meta_error: demasiado rápido (Meta 130429)", "pending", 1); // reintento con espera
    reloj = new Date(reloj.getTime() + 301_000);
    await camp.avanzarCampana(orgM, c.id, d);
    const tras = await camp.obtenerCampana(orgM, c.id);
    expect(tras?.estado).toBe("en_curso"); // frena, no pausa
    expect((await tareas(c.id)).length).toBe(3); // y NO encoló el segundo lote
    expect(new Date(tras!.proximoLoteEn!).getTime() - reloj.getTime()).toBeGreaterThanOrEqual(10 * 60_000 - 1000);
    expect(avisos).toContain("Campaña más lenta");
    // Pasado el freno (y fuera de la ventana de 10 min de la ráfaga), sigue con el ritmo normal.
    reloj = new Date(reloj.getTime() + 11 * 60_000);
    await db.update(schema.automationQueue).set({ status: "completed", error: null }).where(eq(schema.automationQueue.dedupeKey, camp.campanaDedupeKey(c.id)));
    await camp.avanzarCampana(orgM, c.id, d);
    expect((await tareas(c.id)).length).toBe(6);
    await camp.accionDeCampana(orgM, c.id, "cancelar", d);
  });

  it("131048: una sola basta para pausar sola, avisar y dejar el motivo", async () => {
    await db.delete(schema.segmentCampaign).where(eq(schema.segmentCampaign.organizationId, orgM));
    avisos.length = 0;
    const { c, d } = await arrancar(["n1", "n2", "n3", "n4", "n5"], { lote: 2 });
    await marcar(c.id, "meta_error: Spam rate limit hit (Meta 131048)", "failed", 1);
    reloj = new Date(reloj.getTime() + 301_000);
    await camp.avanzarCampana(orgM, c.id, d);
    const tras = await camp.obtenerCampana(orgM, c.id);
    expect(tras?.estado).toBe("pausada");
    expect(tras?.motivoPausa).toBe("meta_131048");
    expect(avisos).toContain("Campaña pausada");
    // Lo encolado que no salió volvió a «por enviar» y no queda nada vivo en la cola.
    expect((await tareas(c.id)).filter((t) => t.status === "pending")).toHaveLength(0);
  });

  it("131049: una persona limitada queda omitida (no es fallo); con 3 en la hora se pausa", async () => {
    await db.delete(schema.segmentCampaign).where(eq(schema.segmentCampaign.organizationId, orgM));
    avisos.length = 0;
    const { c, d } = await arrancar(["p1", "p2", "p3", "p4", "p5", "p6"], { lote: 2 });
    await marcar(c.id, "meta_error: limitado (Meta 131049)", "failed", 1);
    reloj = new Date(reloj.getTime() + 301_000);
    await camp.avanzarCampana(orgM, c.id, d);
    // Una sola: no pausa, y esa persona queda «omitida» con su motivo en palabras de negocio.
    let tras = await camp.obtenerCampana(orgM, c.id);
    expect(tras?.estado).toBe("en_curso");
    expect(tras?.contadores.fallido).toBe(0);
    expect(tras?.contadores.omitido).toBeGreaterThanOrEqual(1);
    const lista = await camp.listarDestinatarios(orgM, c.id, { estado: "omitido", pagina: 1, porPagina: 50 });
    expect(lista.items.some((i) => (i.motivo ?? "").startsWith("Meta no entregó el mensaje"))).toBe(true);
    // Dos más en la misma hora → tres: se pausa.
    await marcar(c.id, "meta_error: limitado (Meta 131049)", "failed", 4);
    reloj = new Date(reloj.getTime() + 301_000);
    await camp.avanzarCampana(orgM, c.id, d);
    tras = await camp.obtenerCampana(orgM, c.id);
    expect(tras?.estado).toBe("pausada");
    expect(tras?.motivoPausa).toBe("meta_131049");
    expect(avisos).toContain("Campaña pausada");
  });

  it("el rechazo que llega después por el webhook (mensaje fallido) cuenta igual", async () => {
    await db.delete(schema.segmentCampaign).where(eq(schema.segmentCampaign.organizationId, orgM));
    avisos.length = 0;
    const { c, d } = await arrancar(["q1", "q2", "q3", "q4"], { lote: 2 });
    // La tarea salió bien, pero Meta lo rechazó después: el mensaje quedó fallido con «(Meta 131048)».
    await db.update(schema.automationQueue).set({ status: "completed" }).where(eq(schema.automationQueue.dedupeKey, camp.campanaDedupeKey(c.id)));
    const [encolado] = await db
      .select({ contactId: schema.segmentCampaignRecipient.contactId })
      .from(schema.segmentCampaignRecipient)
      .where(and(eq(schema.segmentCampaignRecipient.campaignId, c.id), eq(schema.segmentCampaignRecipient.status, "encolado")))
      .limit(1);
    const [conv] = await db.select({ id: schema.conversation.id }).from(schema.conversation).where(eq(schema.conversation.contactId, encolado!.contactId));
    await db.insert(schema.message).values({
      id: `msg_q1${tag}`,
      organizationId: orgM,
      conversationId: conv!.id,
      direction: "out",
      origin: "automation",
      status: "failed",
      error: "Meta frenó el envío por límite de spam (Meta 131048)",
      createdAt: new Date(Date.now() + 1000),
    } as never);
    reloj = new Date(Date.now() + 301_000);
    await camp.avanzarCampana(orgM, c.id, d);
    const tras = await camp.obtenerCampana(orgM, c.id);
    expect(tras?.estado).toBe("pausada");
    expect(tras?.motivoPausa).toBe("meta_131048");
  });

  it("sin señales de Meta no cambia nada, y otra campaña/organización no se contagia", async () => {
    const s = await camp.leerSenalesMeta(chica, "scp_inexistente", new Date());
    expect(s).toEqual({ c131049: 0, c131048: 0, c130429: 0, rafagaReciente: 0 });
    // Las señales de las campañas de arriba no aparecen para otra campaña de la misma organización.
    const otras = await db.select({ id: schema.segmentCampaign.id }).from(schema.segmentCampaign).where(eq(schema.segmentCampaign.organizationId, orgM));
    expect(otras.length).toBeGreaterThan(0);
    const vacia = await camp.leerSenalesMeta(orgM, "scp_otra_campana", new Date());
    expect(vacia.c131048 + vacia.c131049 + vacia.c130429).toBe(0);
  });

  it("el barrido recorre primero lo vencido, y las inactivas solo cuando se piden", async () => {
    await db.delete(schema.segmentCampaign).where(eq(schema.segmentCampaign.organizationId, orgM));
    const { c, d } = await arrancar(["r1", "r2", "r3"], { lote: 3 });
    reloj = new Date(reloj.getTime() + 10_000);
    const sin = await camp.tickCampanas(reloj, d, { inactivas: false });
    expect(sin.campanas).toBe(0); // el lote aún no vence (cada 5 min)
    reloj = new Date(reloj.getTime() + 301_000);
    const con = await camp.tickCampanas(reloj, d, { inactivas: true });
    expect(con.campanas).toBeGreaterThanOrEqual(1);
    await camp.accionDeCampana(orgM, c.id, "cancelar", d);
  });
});
