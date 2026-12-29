import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * «Le interesó» por lo que la persona ESCRIBIÓ (cuarta fuente), contra PostgreSQL REAL (`pnpm test:db`).
 * Caso de negocio: el anuncio del Combo Fresh llega con un saludo prellenado («Vi la promo de COMBO FRESH…») y no hay
 * flujo de anuncio ni registro de interés; aun así esa gente preguntó por el combo y, si nunca compró, es el público
 * de una campaña de seguimiento. Crea su propia organización y la borra al final.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("segmentos: interés por lo que escribió", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let seg: typeof import("@/server/segments/vista-previa");
  let parse: (typeof import("@/lib/segments/filtros"))["vistaPreviaSchema"]["parse"];

  const tag = Date.now().toString(36);
  const org = `org_ic${tag}`;
  const otra = `org_id${tag}`;
  const COMBO = `cmb_ic${tag}`;
  const CORTO = `srv_ic${tag}c`; // «Fad»: demasiado corto para reconocerlo en texto
  const PORCIEN = `srv_ic${tag}p`; // nombre con un comodín de LIKE
  const hace = (h: number) => new Date(Date.now() - h * 3_600_000);

  const preview = (filtros: Record<string, unknown>) => seg.calcularVistaPrevia(org, parse({ filtros, porPagina: 100 }));
  const ids = (r: Awaited<ReturnType<typeof preview>>) => r.lista.items.map((i) => i.id.replace(`_${tag}`, "")).sort();

  let n = 0;
  async function persona(clave: string, mensajes: Array<{ dir: "in" | "out"; texto: string }>, opts: { prueba?: boolean; orgId?: string; comproCombo?: boolean } = {}) {
    const orgId = opts.orgId ?? org;
    const id = `${clave}_${tag}`;
    const phone = `5191${tag.replace(/\D/g, "").padEnd(2, "1").slice(0, 2)}${String(1000 + ++n).padStart(5, "0")}`;
    await db.insert(schema.contact).values({ id, organizationId: orgId, waIdentity: phone, phone, name: `Persona ${clave}` });
    const cv = `cv_${clave}_${tag}`;
    await db.insert(schema.conversation).values({ id: cv, organizationId: orgId, contactId: id, isTest: !!opts.prueba, lastInboundAt: hace(2) });
    let i = 0;
    for (const m of mensajes) {
      await db.insert(schema.message).values({
        id: `msg_${clave}_${tag}_${i++}`,
        organizationId: orgId,
        conversationId: cv,
        direction: m.dir,
        origin: m.dir === "in" ? "operator" : "manual",
        type: "text",
        text: m.texto,
        status: m.dir === "in" ? "received" : "sent",
      } as never);
    }
    if (opts.comproCombo) {
      const sale = `sls_${clave}_${tag}`;
      await db.insert(schema.serviceSale).values({ id: sale, organizationId: orgId, contactId: id, customerName: `Persona ${clave}`, comboId: COMBO, amountCents: 2500, staffCommissionCents: 0, businessNetCents: 2500, paymentMethod: "efectivo" });
    }
    return id;
  }

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    seg = await import("@/server/segments/vista-previa");
    const sch = (await import("@/lib/segments/filtros")).vistaPreviaSchema;
    parse = sch.parse.bind(sch);

    await db.insert(schema.organization).values([
      { id: org, name: `Interés chat ${tag}` },
      { id: otra, name: `Interés otra ${tag}` },
    ]);
    await db.insert(schema.combo).values({ id: COMBO, organizationId: org, name: "COMBO FRESH", description: "Corte y asesoría", priceCents: 2500 } as never);
    await db.insert(schema.service).values([
      { id: CORTO, organizationId: org, name: "Fad", priceCents: 1000 },
      { id: PORCIEN, organizationId: org, name: "Corte 100%", priceCents: 1000 },
    ]);

    // A — el saludo prellenado del anuncio, en mayúsculas, y nunca compró.
    await persona("A", [{ dir: "in", texto: "¡Hola! 💈 Vi la promo de COMBO FRESH y quisiera agendar mi cita." }]);
    // B — lo escribió en minúsculas y con otra frase; nunca compró.
    await persona("B", [{ dir: "in", texto: "hola cuanto cuesta el combo fresh?" }]);
    // C — preguntó y luego lo compró: es cliente.
    await persona("C", [{ dir: "in", texto: "Quiero el Combo Fresh" }], { comproCombo: true });
    // D — solo el EQUIPO mencionó el combo (saliente): no preguntó por él.
    await persona("D", [{ dir: "in", texto: "Hola, ¿qué precios manejan?" }, { dir: "out", texto: "Te explico el COMBO FRESH (S/. 25)" }]);
    // E — chat de prueba del Laboratorio: no cuenta.
    await persona("E", [{ dir: "in", texto: "Quiero el combo fresh" }], { prueba: true });
    // F — nombre parcial: «combo» a secas no es «COMBO FRESH».
    await persona("F", [{ dir: "in", texto: "¿Tienen algún combo para barba?" }]);
    // G — menciona «Fad»: el nombre es demasiado corto para reconocerlo por texto.
    await persona("G", [{ dir: "in", texto: "quiero un fad bajo" }]);
    // H — un % tecleado no es un comodín: «Corte 100%» solo coincide con ese texto exacto.
    await persona("H", [{ dir: "in", texto: "Quiero un Corte 100% limpio" }]);
    await persona("I", [{ dir: "in", texto: "Quiero un Corte 1000 limpio" }]);
    // Z — de OTRA organización con el mismo texto: nunca debe aparecer.
    await persona("Z", [{ dir: "in", texto: "Vi la promo de COMBO FRESH" }], { orgId: otra });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
    await db.delete(schema.organization).where(eq(schema.organization.id, otra));
  });

  it("encuentra a quien escribió el nombre del combo, sin importar mayúsculas, y no a quien solo lo oyó del equipo", async () => {
    expect(ids(await preview({ servicioInteresId: COMBO }))).toEqual(["A", "B", "C"]);
  });

  it("el caso de negocio: preguntaron por el combo y nunca compraron", async () => {
    expect(ids(await preview({ servicioInteresId: COMBO, cliente: "no" }))).toEqual(["A", "B"]);
  });

  it("ni el chat de pruebas ni otra organización cuentan", async () => {
    const r = await preview({ servicioInteresId: COMBO });
    expect(ids(r)).not.toContain("E");
    expect(ids(r)).not.toContain("Z");
  });

  it("un nombre demasiado corto no se busca en el texto", async () => {
    expect(ids(await preview({ servicioInteresId: CORTO }))).toEqual([]);
  });

  it("los comodines del nombre se escapan: «100%» no captura «1000»", async () => {
    expect(ids(await preview({ servicioInteresId: PORCIEN }))).toEqual(["H"]);
  });

  it("es de solo lectura: no cambia ninguna fila", async () => {
    const antes = await db.select().from(schema.message).where(eq(schema.message.organizationId, org));
    await preview({ servicioInteresId: COMBO });
    const despues = await db.select().from(schema.message).where(eq(schema.message.organizationId, org));
    expect(despues.length).toBe(antes.length);
  });
});
