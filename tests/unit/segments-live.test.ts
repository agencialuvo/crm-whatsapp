import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Segmentos (Paso 1) contra PostgreSQL REAL (`pnpm test:db`): el SQL de los filtros («ya es cliente», «no agendó»,
 * servicio realizado vs. de interés, origen/anuncio) y el aislamiento entre organizaciones. Crea su propia
 * organización (y una segunda para el aislamiento) y las borra al final. La vista previa es de solo lectura: la prueba
 * también comprueba que no cambia ninguna fila.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("segmentos contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let seg: typeof import("@/server/segments/vista-previa");
  let parse: (typeof import("@/lib/segments/filtros"))["vistaPreviaSchema"]["parse"];

  const tag = Date.now().toString(36);
  const org = `org_sg${tag}`;
  const otra = `org_sh${tag}`;
  const S1 = `srv_sg${tag}1`;
  const S2 = `srv_sg${tag}2`;
  const AD = `ad_${tag}`;
  const hace = (h: number) => new Date(Date.now() - h * 3_600_000);

  const preview = (filtros: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    seg.calcularVistaPrevia(org, parse({ filtros, porPagina: 100, ...extra }));
  const ids = (r: Awaited<ReturnType<typeof preview>>) => r.lista.items.map((i) => i.id.replace(`_${tag}`, "")).sort();

  async function contacto(clave: string, extra: Record<string, unknown> = {}, chat: { entrante?: Date | null; prueba?: boolean } | null = {}) {
    const id = `${clave}_${tag}`;
    const phone = (extra.phone as string | null | undefined) === undefined ? `5198${tag.replace(/\D/g, "").padEnd(3, "1").slice(0, 3)}${String(clave.charCodeAt(0)).padStart(4, "0")}` : (extra.phone as string | null);
    await db.insert(schema.contact).values({
      id,
      organizationId: org,
      waIdentity: phone ?? `bsuid:${clave}${tag}`,
      phone,
      name: `Contacto ${clave}`,
      ...extra,
    } as never);
    if (chat) {
      await db.insert(schema.conversation).values({
        id: `cv_${clave}_${tag}`,
        organizationId: org,
        contactId: id,
        isTest: !!chat.prueba,
        lastInboundAt: chat.entrante === undefined ? hace(2) : chat.entrante,
      });
    }
    return id;
  }

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    seg = await import("@/server/segments/vista-previa");
    parse = (await import("@/lib/segments/filtros")).vistaPreviaSchema.parse.bind((await import("@/lib/segments/filtros")).vistaPreviaSchema);

    await db.insert(schema.organization).values([
      { id: org, name: `Segmentos live ${tag}` },
      { id: otra, name: `Segmentos otra ${tag}` },
    ]);
    await db.insert(schema.service).values([
      { id: S1, organizationId: org, name: "Servicio Uno", priceCents: 5000 },
      { id: S2, organizationId: org, name: "Servicio Dos", priceCents: 6000 },
    ]);

    // A — cliente: pagó S1 y asistió a una cita de S1. Escribió hace 2 h.
    const a = await contacto("A");
    await db.insert(schema.booking).values({ id: `bk_A_${tag}`, organizationId: org, contactId: a, status: "realizada", scheduledAt: hace(24 * 20), durationMinutes: 30, serviceId: S1 });
    const sale = `sls_A_${tag}`;
    await db.insert(schema.serviceSale).values({ id: sale, organizationId: org, contactId: a, customerName: "Contacto A", serviceId: S1, amountCents: 5000, staffCommissionCents: 0, businessNetCents: 5000, paymentMethod: "efectivo" });
    await db.insert(schema.serviceSaleItem).values({ id: `ssi_A_${tag}`, organizationId: org, saleId: sale, serviceId: S1, amountCents: 5000 });

    // B — lead de un anuncio de S2, nunca agendó, escribió hace 40 h (fuera de las 24 h). Tiene un BSUID.
    const b = await contacto("B", { waUserId: `W${tag}` }, { entrante: hace(40) });
    const convB = `cv_B_${tag}`;
    await db.insert(schema.adAttribution).values({ id: `aa_B_${tag}`, organizationId: org, contactId: b, conversationId: convB, sourceId: AD, headline: "Anuncio de prueba", raw: {} });
    await db.insert(schema.adFlow).values({ id: `adf_${tag}`, organizationId: org, sourceId: AD, serviceId: S2 });

    // C — solo canceló una cita de S2; escribió hace 10 días.
    const c = await contacto("C", {}, { entrante: hace(24 * 10) });
    await db.insert(schema.booking).values({ id: `bk_C_${tag}`, organizationId: org, contactId: c, status: "cancelada", scheduledAt: hace(24 * 9), durationMinutes: 30, serviceId: S2 });

    // D — pidió la baja.
    await contacto("D", { optedOutAt: new Date() });

    // E — la MISMA persona que B, registrada solo por su BSUID.
    await contacto("E", { phone: null, waIdentity: `bsuid:W${tag}`, waUserId: `W${tag}` });

    // F — solo existe en el Laboratorio.
    await contacto("F", {}, { prueba: true });

    // G — no llegó a su cita y nunca asistió.
    const g = await contacto("G");
    await db.insert(schema.booking).values({ id: `bk_G_${tag}`, organizationId: org, contactId: g, status: "no_show", scheduledAt: hace(24 * 3), durationMinutes: 30, serviceId: S1 });

    // H — sin ningún chat, con teléfono: se le abriría con plantilla.
    await contacto("H", {}, null);

    // Z — de OTRA organización: nunca debe aparecer.
    await db.insert(schema.contact).values({ id: `Z_${tag}`, organizationId: otra, waIdentity: `5197${tag.replace(/\D/g, "").padEnd(6, "2").slice(0, 6)}`, name: "Ajeno" });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
    await db.delete(schema.organization).where(eq(schema.organization.id, otra));
  });

  it("sin filtros: todos los contactos de WhatsApp de ESTA organización, y los motivos suman los excluidos", async () => {
    const r = await preview();
    expect(r.totales.coinciden).toBe(8); // A–H; Z es de otra organización
    expect(r.totales.listos + r.totales.excluidos).toBe(8);
    expect(Object.values(r.excluidos).reduce((x, y) => x + y, 0)).toBe(r.totales.excluidos);
    expect(r.excluidos.opted_out).toBe(1); // D
    expect(r.excluidos.test_only).toBe(1); // F
    expect(r.excluidos.duplicate).toBe(1); // E (misma persona que B)
    expect(r.listos).toEqual({ enVentana: 2, soloPlantilla: 2, abreChat: 1 }); // A,G · B,C · H
    expect(ids(r)).not.toContain("Z");
  });

  it("«Ya es cliente» mira ventas y citas realizadas; «aún no» es el resto", async () => {
    expect(ids(await preview({ cliente: "si" }))).toEqual(["A"]);
    expect(ids(await preview({ cliente: "no" }))).toEqual(["B", "C", "D", "E", "F", "G", "H"]);
  });

  it("«No agendó» = sin citas o solo canceladas; «No llegó» = no-show sin asistencia", async () => {
    expect(ids(await preview({ agenda: "no_agendo" }))).toEqual(["B", "C", "D", "E", "F", "H"]);
    expect(ids(await preview({ agenda: "no_llego" }))).toEqual(["G"]);
    expect(ids(await preview({ agenda: "asistio" }))).toEqual(["A"]);
  });

  it("la ventana mínima desde su última consulta evita perseguir leads recién llegados", async () => {
    // B escribió hace 40 h y C hace 10 días; A, F, G y D hace 2 h; H no tiene chat (cuenta desde que se registró: ahora).
    expect(ids(await preview({ agenda: "no_agendo", consultaHaceDias: 7 }))).toEqual(["C"]);
    expect(ids(await preview({ agenda: "no_agendo", consultaHaceDias: 1 }))).toEqual(["B", "C"]);
  });

  it("servicio realizado ≠ servicio de interés (el interés no exige haber agendado)", async () => {
    expect(ids(await preview({ servicioRealizadoId: S1 }))).toEqual(["A"]);
    expect(ids(await preview({ servicioRealizadoId: S2 }))).toEqual([]);
    // S2: B por el anuncio (nunca agendó) y C por la cita que canceló.
    expect(ids(await preview({ servicioInteresId: S2 }))).toEqual(["B", "C"]);
    // «Interesados en S2 que no agendaron» — el caso de negocio.
    expect(ids(await preview({ servicioInteresId: S2, agenda: "no_agendo" }))).toEqual(["B", "C"]);
    // «Tomaron S1 y les interesa S2».
    expect(ids(await preview({ servicioRealizadoId: S1, servicioInteresId: S2 }))).toEqual([]);
  });

  it("origen: de un anuncio / de uno concreto / sin anuncio, y lo imposible da cero", async () => {
    expect(ids(await preview({ origen: "anuncio" }))).toEqual(["B"]);
    expect(ids(await preview({ anuncioId: AD }))).toEqual(["B"]);
    expect(ids(await preview({ anuncioId: "otro-anuncio" }))).toEqual([]);
    expect(ids(await preview({ origen: "sin_anuncio" }))).toEqual(["A", "C", "D", "E", "F", "G", "H"]);
    expect((await preview({ origen: "sin_anuncio", anuncioId: AD })).totales.coinciden).toBe(0);
  });

  it("«mensaje libre» deja fuera a quien no escribió en 24 h y a quien no tiene chat", async () => {
    const r = await preview({ modo: "libre" });
    expect(r.excluidos.outside_window).toBe(3); // B, C, H
    // A, G y E: E es otro registro de la persona B, pero SÍ escribió hace 2 h, así que a esa persona se le puede escribir por ahí.
    expect(r.listos.enVentana).toBe(3);
    expect(r.excluidos.duplicate).toBe(0);
    expect(r.listos.soloPlantilla + r.listos.abreChat).toBe(0);
  });

  it("el detalle de la lista trae el anuncio, el interés, lo comprado y la última cita", async () => {
    const r = await preview({}, { ver: "listos" });
    const por = (c: string) => r.lista.items.find((i) => i.id === `${c}_${tag}`);
    expect(por("B")).toMatchObject({ origen: "Anuncio de prueba", interes: "Servicio Dos (anuncio)", esCliente: false, ultimaCita: null });
    expect(por("A")).toMatchObject({ esCliente: true, comprado: "Servicio Uno" });
    expect(por("A")?.ultimaCita?.estado).toBe("realizada");
    expect(por("E")).toBeUndefined(); // duplicado: no está entre los listos
  });

  it("paginación: pide por páginas sin perder el total", async () => {
    const p1 = await preview({}, { porPagina: 3, pagina: 1 });
    const p3 = await preview({}, { porPagina: 3, pagina: 3 });
    expect(p1.lista.items).toHaveLength(3);
    expect(p1.lista.total).toBe(8);
    expect(p3.lista.items).toHaveLength(2);
  });

  it("las opciones traen servicios y el anuncio de ESTA organización", async () => {
    const o = await seg.cargarOpciones(org);
    expect(o.servicios.map((s) => s.id)).toEqual(expect.arrayContaining([S1, S2]));
    expect(o.anuncios.find((a) => a.id === AD)).toMatchObject({ nombre: "Anuncio de prueba", contactos: 1 });
    expect((await seg.cargarOpciones(otra)).anuncios).toEqual([]);
  });

  it("es de solo lectura: no cambia ninguna fila", async () => {
    const cuentas = async () => ({
      contactos: (await db.select().from(schema.contact).where(eq(schema.contact.organizationId, org))).length,
      colas: (await db.select().from(schema.automationQueue).where(eq(schema.automationQueue.organizationId, org))).length,
      mensajes: (await db.select().from(schema.message).where(eq(schema.message.organizationId, org))).length,
    });
    const antes = await cuentas();
    await preview({ agenda: "no_agendo" });
    expect(await cuentas()).toEqual(antes);
  });
});
