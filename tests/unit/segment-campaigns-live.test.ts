import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Segmentos (Paso 3) contra PostgreSQL REAL (`pnpm test:db`): campañas a un segmento — audiencia y exclusiones
 * persistidas, permiso para promociones, lotes con ritmo, reclamar → encolar → soltar si falla, pausa/reanudación sin
 * duplicar, cancelación sin tareas huérfanas, conciliación y aislamiento entre organizaciones.
 *
 * Crea sus propias organizaciones y las borra al final (cascade). NO envía nada a WhatsApp: el worker del motor no corre
 * aquí; las pruebas de «encolar» usan la cola real (se comprueba la fila) o un doble que falla a propósito.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("campañas de segmento contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let camp: typeof import("@/server/segments/campanas");

  const tag = Date.now().toString(36);
  const org = `org_cp${tag}`;
  const otra = `org_cq${tag}`;
  const S1 = `srv_cp${tag}`;
  const TPL_U = `tpl_u${tag}`;
  const TPL_M = `tpl_m${tag}`;
  const F_OK = `aut_ok${tag}`;
  const F_MKT = `aut_mk${tag}`;
  const F_TXT = `aut_tx${tag}`;
  const F_OFF = `aut_of${tag}`;
  const F_TRIG = `aut_tr${tag}`;
  const F_AJENO = `aut_aj${tag}`;
  const ct = (c: string) => `ct_${c}${tag}`;
  const t0 = new Date();
  const hace = (h: number) => new Date(t0.getTime() - h * 3_600_000);

  /** Reloj controlable y un enqueue que se puede romper a propósito. */
  let reloj = new Date();
  let fallar = 0; // cuántos enqueue siguientes lanzan
  const encolados: string[] = [];
  const avisos: string[] = [];
  const doble = (real = false): import("@/server/segments/campanas").CampanaDeps => ({
    ...(camp.dbCampanaDeps as import("@/server/segments/campanas").CampanaDeps),
    now: () => reloj,
    notify: (async (_o: string, i: { title: string }) => {
      avisos.push(i.title);
    }) as never,
    enqueue: real
      ? camp.dbCampanaDeps.enqueue
      : async (i) => {
          if (fallar > 0) {
            fallar--;
            throw new Error("la cola se cayó");
          }
          encolados.push(i.contactId);
          return true;
        },
  });

  const filas = (campaignId: string) =>
    db.select().from(schema.segmentCampaignRecipient).where(eq(schema.segmentCampaignRecipient.campaignId, campaignId));
  const estados = async (campaignId: string) => {
    const out: Record<string, string> = {};
    for (const f of await filas(campaignId)) out[f.contactId.replace(tag, "").replace("ct_", "")] = f.reason ? `${f.status}:${f.reason}` : f.status;
    return out;
  };
  const colaDe = (campaignId: string) =>
    db
      .select()
      .from(schema.automationQueue)
      .where(and(eq(schema.automationQueue.organizationId, org), eq(schema.automationQueue.dedupeKey, camp.campanaDedupeKey(campaignId))));

  async function contacto(clave: string, opts: { chat?: "ventana" | "vieja" | null; consintio?: boolean; baja?: boolean; organizationId?: string } = {}) {
    const o = opts.organizationId ?? org;
    const phone = `5196${tag.replace(/\D/g, "").padEnd(3, "1").slice(0, 3)}${String(clave.charCodeAt(0)).padStart(4, "0")}`;
    await db.insert(schema.contact).values({
      id: ct(clave),
      organizationId: o,
      waIdentity: phone,
      phone,
      name: `Contacto ${clave}`,
      optedOutAt: opts.baja ? new Date() : null,
      whatsappConsentAt: opts.consintio ? new Date() : null,
      whatsappConsentSource: opts.consintio ? "presencial" : null,
    } as never);
    if (opts.chat !== null) {
      await db.insert(schema.conversation).values({
        id: `cv_${clave}${tag}`,
        organizationId: o,
        contactId: ct(clave),
        lastInboundAt: opts.chat === "vieja" ? hace(60) : hace(2),
      });
    }
    return ct(clave);
  }
  const interes = (clave: string) =>
    db.insert(schema.contactInterest).values({ id: `cin_${clave}${tag}`, organizationId: org, contactId: ct(clave), serviceId: S1, source: "agent" });

  async function flujo(id: string, trigger: string, config: unknown, over: Record<string, unknown> = {}, organizationId = org) {
    await db.insert(schema.automationFlow).values({ id, organizationId, name: id, triggerType: trigger as never, active: true, ...over });
    await db.insert(schema.automationStep).values({ id: `stp_${id}`, organizationId, flowId: id, stepType: "send_whatsapp", config, positionY: 100 });
  }
  const nueva = (over: Record<string, unknown> = {}) =>
    camp.crearCampana(
      org,
      null,
      {
        nombre: "Reactivar",
        flujoId: F_OK,
        filtros: { servicioInteresId: S1 } as never,
        proposito: "seguimiento",
        exigirConsentimiento: false,
        maxDestinatarios: 500,
        loteTamano: 2,
        intervaloSegundos: 300,
        ...over,
      } as never,
      doble()
    );

  beforeAll(async () => {
    process.env.AUTOMATIONS = "on";
    ({ eq, and } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    camp = await import("@/server/segments/campanas");

    await db.insert(schema.organization).values([
      { id: org, name: `Campañas live ${tag}` },
      { id: otra, name: `Campañas otra ${tag}` },
    ]);
    await db.insert(schema.service).values({ id: S1, organizationId: org, name: "Barba", priceCents: 3000 });
    await db.insert(schema.template).values([
      { id: TPL_U, organizationId: org, name: `seguimiento_${tag}`, language: "es", category: "UTILITY", body: "Hola {{1}}", status: "approved" },
      { id: TPL_M, organizationId: org, name: `promo_${tag}`, language: "es", category: "MARKETING", body: "Hola {{1}}", status: "approved" },
    ]);
    await flujo(F_OK, "manual", { templateId: TPL_U, variables: ["{{name}}"] });
    await flujo(F_MKT, "manual", { templateId: TPL_M, variables: ["{{name}}"] });
    await flujo(F_TXT, "manual", { content: "Hola, ¿sigues interesado?" });
    await flujo(F_OFF, "manual", { templateId: TPL_U, variables: ["{{name}}"] }, { active: false });
    await flujo(F_TRIG, "lead_created", { templateId: TPL_U, variables: ["{{name}}"] });
    await flujo(F_AJENO, "manual", { content: "x" }, {}, otra);

    // Todos preguntaron por Barba y nunca agendaron.
    await contacto("A", { consintio: true }); // en ventana, con permiso
    await contacto("B", { chat: "vieja" }); // fuera de 24 h, sin permiso
    await contacto("C", { baja: true }); // pidió la baja
    await contacto("D", { chat: null, consintio: true }); // sin chat, con teléfono y permiso
    await contacto("E"); // se ignorará su número
    await contacto("F", { chat: "vieja" }); // de refuerzo para lotes
    await contacto("G", { organizationId: otra }); // de otra organización
    for (const c of ["A", "B", "C", "D", "E", "F"]) await interes(c);

    // El número de E está en la lista de ignorados.
    const { ignoreKeysOfContact } = await import("@/lib/ignored-number");
    const [e] = await db.select().from(schema.contact).where(eq(schema.contact.id, ct("E")));
    await db.insert(schema.ignoredNumber).values({ id: `ign_${tag}`, organizationId: org, channel: "whatsapp", key: ignoreKeysOfContact(e as never)[0]! });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
    await db.delete(schema.organization).where(eq(schema.organization.id, otra));
  });

  it("el flujo debe servir: manual, encendido, que abra con plantilla, sin plantilla de Marketing en un seguimiento", async () => {
    const f = (flujoId: string, extra: Record<string, unknown> = {}) => nueva({ flujoId, ...extra });
    await expect(f(F_TRIG)).rejects.toMatchObject({ code: "not_manual_flow" });
    await expect(f(F_OFF)).rejects.toMatchObject({ code: "flow_inactive" });
    await expect(f(F_TXT)).rejects.toMatchObject({ code: "template_required" }); // texto libre no abre a quien lleva días sin escribir
    await expect(f(F_MKT)).rejects.toMatchObject({ code: "marketing_template" });
    await expect(f(F_AJENO)).rejects.toMatchObject({ code: "not_found" }); // un flujo de otra organización no existe aquí
    await expect(f(F_OK, { filtros: { servicioInteresId: "srv_no_existe" } })).rejects.toMatchObject({ code: "empty_audience" });
    expect(await camp.listarCampanas(org)).toHaveLength(0); // ninguna dejó rastro
  });

  it("crear: persiste a TODOS (también los excluidos con su motivo) y no envía nada", async () => {
    const c = await nueva();
    expect(c.estado).toBe("borrador");
    expect(c.audiencia).toMatchObject({ coinciden: 6, listos: 4, excluidos: 2 });
    expect(c.audiencia.porMotivo).toMatchObject({ opted_out: 1, ignored: 1 });
    expect(await estados(c.id)).toEqual({ A: "pendiente", B: "pendiente", C: "omitido:opted_out", D: "pendiente", E: "omitido:ignored", F: "pendiente" });
    expect(c.contadores).toMatchObject({ pendiente: 4, omitido: 2, total: 6 });
    expect(await colaDe(c.id)).toHaveLength(0);
    expect(encolados).toHaveLength(0);
  });

  it("el tope de la campaña deja el resto omitido «por el tope»", async () => {
    const c = await nueva({ maxDestinatarios: 2 });
    const e = await estados(c.id);
    expect(Object.values(e).filter((x) => x === "pendiente")).toHaveLength(2);
    expect(Object.values(e).filter((x) => x === "omitido:over_limit")).toHaveLength(2);
    await camp.accionDeCampana(org, c.id, "cancelar", doble());
  });

  it("promoción: exige el permiso de WhatsApp (solo A y D lo dieron) y acepta la plantilla de Marketing", async () => {
    const c = await nueva({ flujoId: F_MKT, proposito: "promocion" });
    expect(c.exigeConsentimiento).toBe(true);
    const e = await estados(c.id);
    expect(e.A).toBe("pendiente");
    expect(e.D).toBe("pendiente");
    expect(e.B).toBe("omitido:no_consent");
    expect(e.F).toBe("omitido:no_consent");
    expect(e.C).toBe("omitido:opted_out"); // la baja manda sobre el permiso
    await camp.accionDeCampana(org, c.id, "cancelar", doble());
  });

  it("lanzar: sale por lotes con el ritmo de la campaña, no todo de golpe", async () => {
    encolados.length = 0;
    reloj = new Date();
    const c = await nueva();
    const d = doble();
    await camp.accionDeCampana(org, c.id, "lanzar", d);
    expect((await camp.obtenerCampana(org, c.id))?.estado).toBe("en_curso");
    expect(encolados).toHaveLength(2); // lote de 2
    expect((await camp.obtenerCampana(org, c.id))?.contadores).toMatchObject({ encolado: 2, pendiente: 2 });

    // Otro barrido enseguida: todavía no toca el siguiente lote.
    expect((await camp.avanzarCampana(org, c.id, d)).encolados).toBe(0);
    expect(encolados).toHaveLength(2);

    // Pasado el intervalo, el siguiente lote.
    reloj = new Date(reloj.getTime() + 301_000);
    expect((await camp.avanzarCampana(org, c.id, d)).encolados).toBe(2);
    expect(new Set(encolados).size).toBe(4); // nadie dos veces
    await camp.accionDeCampana(org, c.id, "cancelar", d);
  });

  it("revalida al enviar: quien se dio de baja DESPUÉS de crear la campaña no recibe nada", async () => {
    encolados.length = 0;
    reloj = new Date();
    const c = await nueva({ loteTamano: 10 });
    await db.update(schema.contact).set({ optedOutAt: new Date() }).where(eq(schema.contact.id, ct("B")));
    await camp.accionDeCampana(org, c.id, "lanzar", doble());
    const e = await estados(c.id);
    expect(e.B).toBe("omitido:opted_out");
    expect(encolados.map((x) => x.replace(tag, "").replace("ct_", "")).sort()).toEqual(["A", "D", "F"]);
    await db.update(schema.contact).set({ optedOutAt: null }).where(eq(schema.contact.id, ct("B")));
    await camp.accionDeCampana(org, c.id, "cancelar", doble());
  });

  it("reclamar → encolar → soltar si falla: vuelve a «por enviar» y, tras 3 intentos, queda fallido a la vista", async () => {
    encolados.length = 0;
    reloj = new Date();
    const c = await nueva({ loteTamano: 1, filtros: { servicioInteresId: S1, agenda: "no_agendo", origen: "cualquiera" } });
    const d = doble();
    fallar = 1;
    await camp.accionDeCampana(org, c.id, "lanzar", d);
    let e = await estados(c.id);
    expect(e.A).toBe("pendiente"); // soltado: nadie queda «en cola» sin estar en la cola
    expect(encolados).toHaveLength(0);
    expect((await filas(c.id)).find((f) => f.contactId === ct("A"))?.attempts).toBe(1);

    // Dos fallos más al mismo contacto → fallido.
    fallar = 2;
    for (let i = 0; i < 2; i++) {
      reloj = new Date(reloj.getTime() + 301_000);
      await camp.avanzarCampana(org, c.id, d);
    }
    e = await estados(c.id);
    expect(e.A).toBe("fallido:enqueue_error");
    // La campaña sigue con los demás.
    reloj = new Date(reloj.getTime() + 301_000);
    await camp.avanzarCampana(org, c.id, d);
    expect(encolados).toHaveLength(1);
    await camp.accionDeCampana(org, c.id, "cancelar", d);
  });

  it("pausar retira lo que no salió de la cola REAL y reanudar lo reencola sin duplicar; cancelar no deja tareas vivas", async () => {
    reloj = new Date();
    const c = await nueva({ loteTamano: 4 });
    const d = doble(true);
    await camp.accionDeCampana(org, c.id, "lanzar", d);
    expect(await colaDe(c.id)).toHaveLength(4);
    expect((await colaDe(c.id)).every((q) => q.status === "pending")).toBe(true);
    const runsAntes = await db.select().from(schema.automationRun).where(and(eq(schema.automationRun.organizationId, org), eq(schema.automationRun.dedupeKey, camp.campanaDedupeKey(c.id))));
    expect(runsAntes).toHaveLength(4);

    await camp.accionDeCampana(org, c.id, "pausar", d);
    expect((await camp.obtenerCampana(org, c.id))?.estado).toBe("pausada");
    expect(await colaDe(c.id)).toHaveLength(0); // ninguna tarea huérfana
    expect(await estados(c.id)).toMatchObject({ A: "pendiente", B: "pendiente", D: "pendiente", F: "pendiente" });
    // Una pausada no avanza aunque pase el tiempo.
    reloj = new Date(reloj.getTime() + 3_600_000);
    expect((await camp.avanzarCampana(org, c.id, d)).encolados).toBe(0);

    await camp.accionDeCampana(org, c.id, "reanudar", d);
    const cola = await colaDe(c.id);
    expect(cola).toHaveLength(4); // uno por contacto, sin duplicados
    expect(new Set(cola.map((q) => q.contactId)).size).toBe(4);

    await camp.accionDeCampana(org, c.id, "cancelar", d);
    expect((await camp.obtenerCampana(org, c.id))?.estado).toBe("cancelada");
    expect((await colaDe(c.id)).filter((q) => q.status === "pending")).toHaveLength(0);
    const e = await estados(c.id);
    expect(Object.values(e).filter((x) => x === "pendiente" || x === "encolado")).toHaveLength(0);
    expect(e.A).toBe("omitido:campaign_cancelled");
    // Terminada: ya no admite acciones.
    await expect(camp.accionDeCampana(org, c.id, "reanudar", d)).rejects.toMatchObject({ code: "invalid_transition" });
  });

  it("concilia lo encolado con lo que dijo el motor, y marca «agendó o compró» después del envío", async () => {
    reloj = new Date();
    const c = await nueva({ loteTamano: 4 });
    const d = doble(true);
    await camp.accionDeCampana(org, c.id, "lanzar", d);
    const cola = await colaDe(c.id);
    const de = (clave: string) => cola.find((q) => q.contactId === ct(clave))!;
    await db.update(schema.automationQueue).set({ status: "completed" }).where(eq(schema.automationQueue.id, de("A").id));
    await db.update(schema.automationQueue).set({ status: "cancelled", error: "skipped_opt_out" }).where(eq(schema.automationQueue.id, de("B").id));
    await db.update(schema.automationQueue).set({ status: "failed", error: "131049: ecosystem" }).where(eq(schema.automationQueue.id, de("D").id));
    // F sigue pendiente.
    await camp.conciliarCampana(org, c.id, new Date());
    expect(await estados(c.id)).toMatchObject({ A: "enviado", B: "omitido:opted_out", D: "fallido:send_failed", F: "encolado" });
    expect((await filas(c.id)).find((f) => f.contactId === ct("D"))?.detail).toContain("131049");

    // A agenda DESPUÉS de que se le escribió → convertido. B no (no se le escribió).
    await db.insert(schema.booking).values({ id: `bk_A${tag}`, organizationId: org, contactId: ct("A"), status: "agendada", scheduledAt: hace(-48), durationMinutes: 30, serviceId: S1 });
    await camp.conciliarCampana(org, c.id, new Date(Date.now() + 1000));
    const e = await estados(c.id);
    expect(e.A).toBe("convertido");
    expect(e.B).toBe("omitido:opted_out");
    await camp.accionDeCampana(org, c.id, "cancelar", d);
    await db.delete(schema.booking).where(eq(schema.booking.id, `bk_A${tag}`));
  });

  it("termina sola cuando no queda nada por enviar y avisa en la campanita", async () => {
    reloj = new Date();
    avisos.length = 0;
    const c = await nueva({ loteTamano: 10 });
    const d = doble(); // el doble «encola» sin crear tarea: para cerrar, se concilia con tareas reales
    await camp.accionDeCampana(org, c.id, "lanzar", doble(true));
    await db.update(schema.automationQueue).set({ status: "completed" }).where(eq(schema.automationQueue.dedupeKey, camp.campanaDedupeKey(c.id)));
    reloj = new Date(reloj.getTime() + 301_000);
    await camp.avanzarCampana(org, c.id, d);
    const final = await camp.obtenerCampana(org, c.id);
    expect(final?.estado).toBe("completada");
    // A ya recibió otra campaña hace minutos (la de la prueba anterior): el enfriamiento la omite en vez de escribirle dos veces.
    expect(final?.contadores).toMatchObject({ enviado: 3, omitido: 3, pendiente: 0, encolado: 0 });
    expect((await estados(c.id)).A).toBe("omitido:recent_campaign");
    expect(avisos).toContain("Campaña terminada");
  });

  it("programada: no sale hasta su hora; el barrido la arranca cuando llega", async () => {
    encolados.length = 0;
    // Empezar de cero: las campañas anteriores de esta organización dejaron envíos recientes que el enfriamiento respetaría.
    await db.delete(schema.segmentCampaign).where(eq(schema.segmentCampaign.organizationId, org));
    reloj = new Date();
    const futuro = new Date(reloj.getTime() + 3_600_000);
    const c = await nueva({ loteTamano: 10, programadaPara: futuro.toISOString() });
    const d = doble();
    await camp.accionDeCampana(org, c.id, "lanzar", d);
    expect((await camp.obtenerCampana(org, c.id))?.estado).toBe("programada");
    await camp.tickCampanas(reloj, d);
    expect(encolados).toHaveLength(0);
    reloj = new Date(futuro.getTime() + 1000);
    await camp.tickCampanas(reloj, d);
    expect((await camp.obtenerCampana(org, c.id))?.estado).toBe("en_curso");
    expect(encolados.length).toBeGreaterThan(0);
    await camp.accionDeCampana(org, c.id, "cancelar", d);
  });

  it("aislamiento: otra organización no ve, no cuenta ni toca estas campañas", async () => {
    const c = (await camp.listarCampanas(org))[0]!;
    expect(await camp.obtenerCampana(otra, c.id)).toBeNull();
    expect(await camp.listarCampanas(otra)).toEqual([]);
    expect((await camp.listarDestinatarios(otra, c.id, { estado: "todos", pagina: 1, porPagina: 50 })).total).toBe(0);
    await expect(camp.accionDeCampana(otra, c.id, "cancelar", doble())).rejects.toMatchObject({ code: "not_found" });
    // Y una campaña de otra organización no puede usar un flujo de ésta.
    await expect(
      camp.crearCampana(otra, null, { nombre: "x", flujoId: F_OK, filtros: {} as never, proposito: "seguimiento", exigirConsentimiento: false, maxDestinatarios: 5, loteTamano: 1, intervaloSegundos: 60 } as never, doble())
    ).rejects.toMatchObject({ code: "not_found" });
    expect((await camp.flujosParaCampana(otra)).map((f) => f.id)).toEqual([F_AJENO]); // solo los suyos
    expect((await camp.flujosParaCampana(org)).map((f) => f.id).sort()).toEqual([F_MKT, F_OK, F_TXT].sort());
  });

  it("los destinatarios se listan por estado y página, con el motivo en palabras de negocio", async () => {
    const c = (await camp.listarCampanas(org)).find((x) => x.audiencia.excluidos >= 2)!;
    const omitidos = await camp.listarDestinatarios(org, c.id, { estado: "omitido", pagina: 1, porPagina: 50 });
    expect(omitidos.total).toBeGreaterThanOrEqual(2);
    expect(omitidos.items.some((i) => i.motivo === "Pidió no recibir mensajes")).toBe(true);
    expect(omitidos.items.some((i) => i.motivo === "Su número está en tu lista de ignorados")).toBe(true);
    const p1 = await camp.listarDestinatarios(org, c.id, { estado: "todos", pagina: 1, porPagina: 2 });
    expect(p1.items).toHaveLength(2);
    expect(p1.total).toBe(6);
  });
});
