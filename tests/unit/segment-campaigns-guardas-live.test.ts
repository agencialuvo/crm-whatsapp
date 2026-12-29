import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Campañas de segmento: los filtros estrictos se vuelven a mirar justo ANTES de encolar cada lote
 * (`pnpm test:db`). La campaña se crea con una foto de la audiencia; entre eso y que salga el lote la persona pudo
 * agendar, pagar, escribir de nuevo, darse de baja o recibir otra campaña. Aquí se prueba que en ese caso queda
 * `omitido` con su motivo y NO se encola.
 *
 * Crea su propia organización y la borra al final (cascade). No envía nada: el encolado es un doble que solo anota.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("campañas: filtros estrictos al enviar, contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let camp: typeof import("@/server/segments/campanas");

  const tag = Date.now().toString(36);
  const org = `org_gd${tag}`;
  const S1 = `srv_gd${tag}`;
  const TPL = `tpl_gd${tag}`;
  const FLUJO = `aut_gd${tag}`;
  const ct = (c: string) => `ct_${c}${tag}`;
  const t0 = new Date();
  const hace = (h: number) => new Date(t0.getTime() - h * 3_600_000);
  const clave = (id: string) => id.replace(tag, "").replace("ct_", "");

  const encolados: string[] = [];
  const doble = (): import("@/server/segments/campanas").CampanaDeps => ({
    ...(camp.dbCampanaDeps as import("@/server/segments/campanas").CampanaDeps),
    now: () => new Date(),
    notify: (async () => undefined) as never,
    enqueue: async (i) => {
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
  const salieron = () => encolados.map(clave).sort();

  /** Pregunta por S1 (interés), escribió hace 72 h (chat vencido: se le abre con plantilla) y nunca compró ni agendó. */
  async function contacto(k: string) {
    const phone = `5195${tag.replace(/\D/g, "").padEnd(3, "1").slice(0, 3)}${String(k.charCodeAt(0)).padStart(4, "0")}`;
    await db.insert(schema.contact).values({ id: ct(k), organizationId: org, waIdentity: phone, phone, name: `Contacto ${k}` });
    await db.insert(schema.conversation).values({ id: `cv_${k}${tag}`, organizationId: org, contactId: ct(k), lastInboundAt: hace(72) });
    await db.insert(schema.contactInterest).values({ id: `cin_${k}${tag}`, organizationId: org, contactId: ct(k), serviceId: S1, source: "agent" });
  }
  const FILTROS = { servicioInteresId: S1, cliente: "no", agenda: "no_agendo", consultaHaceDias: 2 } as never;
  const nueva = (over: Record<string, unknown> = {}) =>
    camp.crearCampana(
      org,
      null,
      { nombre: "Seguimiento", flujoId: FLUJO, filtros: FILTROS, proposito: "seguimiento", exigirConsentimiento: false, maxDestinatarios: 500, loteTamano: 50, intervaloSegundos: 300, ...over } as never,
      doble()
    );

  /** Otra campaña le escribió a `k` hace `dias` días. */
  async function otraCampaniaLeEscribio(k: string, dias: number) {
    const id = `scp_ot${k}${tag}`;
    await db.insert(schema.segmentCampaign).values({ id, organizationId: org, name: "Otra", status: "completada", filters: {}, audience: {} } as never);
    await db.insert(schema.segmentCampaignRecipient).values({
      id: `scr_ot${k}${tag}`,
      organizationId: org,
      campaignId: id,
      contactId: ct(k),
      position: 0,
      status: "enviado",
      resolvedAt: new Date(t0.getTime() - dias * 86_400_000),
    } as never);
  }

  beforeAll(async () => {
    process.env.AUTOMATIONS = "on";
    ({ eq } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    camp = await import("@/server/segments/campanas");

    await db.insert(schema.organization).values({ id: org, name: `Guardas live ${tag}` });
    await db.insert(schema.service).values({ id: S1, organizationId: org, name: "Barba", priceCents: 3000 });
    await db.insert(schema.template).values({ id: TPL, organizationId: org, name: `seg_${tag}`, language: "es", category: "UTILITY", body: "Hola {{1}}", status: "approved" });
    await db.insert(schema.automationFlow).values({ id: FLUJO, organizationId: org, name: FLUJO, triggerType: "manual" as never, active: true });
    await db.insert(schema.automationStep).values({
      id: `stp_${FLUJO}`,
      organizationId: org,
      flowId: FLUJO,
      stepType: "send_whatsapp",
      config: { templateId: TPL, variables: ["{{name}}"] },
      positionY: 100,
    });
    // A control · B agenda · H cita cancelada (no cuenta) · C paga · I cita realizada · D baja · E otra campaña reciente
    // F escribe de nuevo · G otra campaña hace 10 días (ya pasó el enfriamiento)
    for (const k of ["A", "B", "H", "C", "I", "D", "E", "F", "G"]) await contacto(k);
    await db.insert(schema.booking).values({ id: `bk_H${tag}`, organizationId: org, contactId: ct("H"), status: "cancelada", scheduledAt: hace(24 * 3), durationMinutes: 30, serviceId: S1 });
    await otraCampaniaLeEscribio("E", 2);
    await otraCampaniaLeEscribio("G", 10);
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  it("la foto de la audiencia incluye a todos (nadie agendó, pagó ni escribió aún); la cita cancelada no estorba", async () => {
    const c = await nueva();
    expect(c.audiencia).toMatchObject({ coinciden: 9, listos: 9, excluidos: 0 });
    expect(c.enfriamientoDias).toBe(7);
    await camp.accionDeCampana(org, c.id, "cancelar", doble());
  });

  it("antes del lote: agendó, pagó, asistió, se dio de baja, escribió de nuevo o recibió otra campaña → omitido y NO se encola", async () => {
    encolados.length = 0;
    const c = await nueva();

    // Después de crearla y ANTES de que salga el lote:
    await db.insert(schema.booking).values({ id: `bk_B${tag}`, organizationId: org, contactId: ct("B"), status: "agendada", scheduledAt: hace(-48), durationMinutes: 30, serviceId: S1 });
    await db.insert(schema.serviceSale).values({ id: `sls_C${tag}`, organizationId: org, contactId: ct("C"), customerName: "Contacto C", serviceId: S1, amountCents: 3000, staffCommissionCents: 0, businessNetCents: 3000, paymentMethod: "efectivo" });
    await db.insert(schema.booking).values({ id: `bk_I${tag}`, organizationId: org, contactId: ct("I"), status: "realizada", scheduledAt: hace(5), durationMinutes: 30, serviceId: S1 });
    await db.update(schema.contact).set({ optedOutAt: new Date() }).where(eq(schema.contact.id, ct("D")));
    await db.update(schema.conversation).set({ lastInboundAt: hace(1) }).where(eq(schema.conversation.contactId, ct("F")));

    await camp.accionDeCampana(org, c.id, "lanzar", doble());

    expect(await estados(c.id)).toEqual({
      A: "encolado",
      B: "omitido:already_booked",
      H: "encolado", // su única cita está cancelada: sigue siendo «no agendó»
      C: "omitido:already_client",
      I: "omitido:already_client",
      D: "omitido:opted_out",
      E: "omitido:recent_campaign",
      F: "omitido:wrote_again",
      G: "encolado", // la otra campaña fue hace 10 días: ya pasó el enfriamiento de 7
    });
    expect(salieron()).toEqual(["A", "G", "H"]);
    // Los omitidos no tienen tarea en la cola (no se encoló nada a su nombre).
    const cola = await db.select().from(schema.automationQueue).where(eq(schema.automationQueue.organizationId, org));
    expect(cola.filter((q) => ["B", "C", "I", "D", "E", "F"].includes(clave(q.contactId ?? "")))).toHaveLength(0);
    // Los motivos se leen en lenguaje de negocio.
    const detalle = await camp.listarDestinatarios(org, c.id, { estado: "omitido", pagina: 1, porPagina: 50 } as never);
    const textos = Object.fromEntries(detalle!.items.map((d) => [clave(d.contactId), d.motivo]));
    expect(textos).toMatchObject({
      B: "Ya agendó una cita",
      C: "Ya es cliente",
      I: "Ya es cliente",
      D: "Pidió no recibir mensajes",
      F: "Volvió a escribir hace poco",
      E: "Ya recibió otra campaña hace pocos días",
    });
    await camp.accionDeCampana(org, c.id, "cancelar", doble());
  });

  it("el enfriamiento es configurable: con 0 días, E (otra campaña hace 2 días) sí sale; con 30, G deja de salir", async () => {
    // Estado limpio de los efectos del caso anterior.
    await db.update(schema.contact).set({ optedOutAt: null }).where(eq(schema.contact.id, ct("D")));
    encolados.length = 0;
    const sin = await nueva({ enfriamientoDias: 0, filtros: { servicioInteresId: S1 } });
    expect(sin.enfriamientoDias).toBe(0);
    await camp.accionDeCampana(org, sin.id, "lanzar", doble());
    const e0 = await estados(sin.id);
    expect(e0.E).toBe("encolado");
    expect(e0.G).toBe("encolado");
    await camp.accionDeCampana(org, sin.id, "cancelar", doble());

    encolados.length = 0;
    const largo = await nueva({ enfriamientoDias: 30, filtros: { servicioInteresId: S1 } });
    await camp.accionDeCampana(org, largo.id, "lanzar", doble());
    const e30 = await estados(largo.id);
    expect(e30.E).toBe("omitido:recent_campaign");
    expect(e30.G).toBe("omitido:recent_campaign");
    await camp.accionDeCampana(org, largo.id, "cancelar", doble());
    await expect(nueva({ enfriamientoDias: 91 })).rejects.toThrow();
  });

  it("sin los filtros «no agendó» ni «aún no es cliente», agendar o pagar NO excluye (la campaña los admite a propósito)", async () => {
    encolados.length = 0;
    const c = await nueva({ filtros: { servicioInteresId: S1 }, enfriamientoDias: 0 });
    await camp.accionDeCampana(org, c.id, "lanzar", doble());
    const e = await estados(c.id);
    expect(e.B).toBe("encolado"); // agendó, pero esta campaña no pidió «no agendó»
    expect(e.C).toBe("encolado"); // pagó, pero no pidió «no es cliente»
    expect(e.F).toBe("encolado"); // escribió hace 1 h: no pidió una ventana mínima
    await camp.accionDeCampana(org, c.id, "cancelar", doble());
  });
});
