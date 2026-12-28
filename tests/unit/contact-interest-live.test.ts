import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Segmentos (Paso 2) contra PostgreSQL REAL (`pnpm test:db`): el registro estructurado de interés
 * (`contact_interest`) — alta idempotente, destino servicio XOR oferta, fuentes anuncio/agente/manual, aislamiento
 * entre organizaciones — y su uso en la vista previa («preguntó por X y no agendó»). Crea sus organizaciones y las
 * borra al final (cascade): no deja rastros.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("interés estructurado contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let sql: (typeof import("drizzle-orm"))["sql"];
  let interes: typeof import("@/server/segments/contact-interest");
  let seg: typeof import("@/server/segments/vista-previa");
  let parse: (typeof import("@/lib/segments/filtros"))["vistaPreviaSchema"]["parse"];

  const tag = Date.now().toString(36);
  const org = `org_ci${tag}`;
  const otra = `org_cj${tag}`;
  const S1 = `srv_ci${tag}1`;
  const S2 = `srv_ci${tag}2`;
  const COMBO = `cmb_ci${tag}`;
  const AJENO = `srv_cj${tag}`; // servicio de OTRA organización
  const AD_CON = `ad_con_${tag}`;
  const AD_INACTIVO = `ad_off_${tag}`;
  const ct = (c: string) => `ct_${c}${tag}`;
  const hace = (h: number) => new Date(Date.now() - h * 3_600_000);

  const preview = (filtros: Record<string, unknown> = {}) => seg.calcularVistaPrevia(org, parse({ filtros, porPagina: 100 }));
  const ids = (r: Awaited<ReturnType<typeof preview>>) => r.lista.items.map((i) => i.id.replace(tag, "").replace("ct_", "")).sort();
  const filas = (organizationId = org) =>
    db.select().from(schema.contactInterest).where(eq(schema.contactInterest.organizationId, organizationId));

  async function contacto(clave: string, organizationId = org) {
    await db.insert(schema.contact).values({
      id: ct(clave),
      organizationId,
      waIdentity: `5195${tag.replace(/\D/g, "").padEnd(3, "1").slice(0, 3)}${String(clave.charCodeAt(0)).padStart(4, "0")}`,
      phone: `5195${tag.replace(/\D/g, "").padEnd(3, "1").slice(0, 3)}${String(clave.charCodeAt(0)).padStart(4, "0")}`,
      name: `Contacto ${clave}`,
    } as never);
    await db.insert(schema.conversation).values({
      id: `cv_${clave}${tag}`,
      organizationId,
      contactId: ct(clave),
      lastInboundAt: hace(48),
    });
    return ct(clave);
  }

  beforeAll(async () => {
    ({ eq, sql } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    interes = await import("@/server/segments/contact-interest");
    seg = await import("@/server/segments/vista-previa");
    const f = await import("@/lib/segments/filtros");
    parse = f.vistaPreviaSchema.parse.bind(f.vistaPreviaSchema);

    await db.insert(schema.organization).values([
      { id: org, name: `Interés live ${tag}` },
      { id: otra, name: `Interés otra ${tag}` },
    ]);
    await db.insert(schema.service).values([
      { id: S1, organizationId: org, name: "Barba", priceCents: 3000 },
      { id: S2, organizationId: org, name: "Corte", priceCents: 4000 },
      { id: AJENO, organizationId: otra, name: "Ajeno", priceCents: 1000 },
    ]);
    await db.insert(schema.combo).values({ id: COMBO, organizationId: org, name: "Combo Fresh", description: "x", priceCents: 9000 });
    await db.insert(schema.adFlow).values([
      { id: `adf_c${tag}`, organizationId: org, sourceId: AD_CON, serviceId: S2, active: true },
      { id: `adf_o${tag}`, organizationId: org, sourceId: AD_INACTIVO, serviceId: S2, active: false },
    ]);
    for (const c of ["A", "B", "C", "D"]) await contacto(c);
    await contacto("Z", otra);
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
    await db.delete(schema.organization).where(eq(schema.organization.id, otra));
  });

  it("registra por servicio y por oferta, y la misma tripleta no duplica: solo mueve last_seen_at", async () => {
    const r1 = await interes.registrarInteres(org, { contactId: ct("A"), serviceId: S1, source: "agent", sourceRef: "cv_1" });
    expect(r1).toEqual({ ok: true, creado: true });
    const antes = (await filas()).find((f) => f.serviceId === S1)!;

    await new Promise((r) => setTimeout(r, 15));
    const r2 = await interes.registrarInteres(org, { contactId: ct("A"), serviceId: S1, source: "agent", sourceRef: "cv_2" });
    expect(r2).toEqual({ ok: true, creado: false });
    const despues = (await filas()).filter((f) => f.serviceId === S1);
    expect(despues).toHaveLength(1);
    expect(despues[0]!.id).toBe(antes.id);
    expect(despues[0]!.firstSeenAt.getTime()).toBe(antes.firstSeenAt.getTime());
    expect(despues[0]!.lastSeenAt.getTime()).toBeGreaterThan(antes.lastSeenAt.getTime());
    expect(despues[0]!.sourceRef).toBe("cv_2");

    expect(await interes.registrarInteres(org, { contactId: ct("A"), comboId: COMBO, source: "agent" })).toEqual({ ok: true, creado: true });
    expect(await interes.registrarInteres(org, { contactId: ct("A"), comboId: COMBO, source: "agent" })).toEqual({ ok: true, creado: false });
    // Otra fuente del mismo destino es otra fila (se sabe de dónde vino cada señal).
    expect(await interes.registrarInteres(org, { contactId: ct("A"), serviceId: S1, source: "manual" })).toEqual({ ok: true, creado: true });
    expect((await filas()).filter((f) => f.contactId === ct("A"))).toHaveLength(3);
  });

  it("el destino es servicio O oferta: el contrato y la base lo imponen", async () => {
    expect(await interes.registrarInteres(org, { contactId: ct("A"), serviceId: S1, comboId: COMBO, source: "manual" })).toEqual({ ok: false, motivo: "invalid" });
    expect(await interes.registrarInteres(org, { contactId: ct("A"), source: "manual" })).toEqual({ ok: false, motivo: "invalid" });
    // Aunque alguien se saltara el servicio, el CHECK de la base lo frena (y no deja la fila).
    await expect(
      db.insert(schema.contactInterest).values({ id: `cin_x${tag}`, organizationId: org, contactId: ct("B"), serviceId: S1, comboId: COMBO, source: "manual" })
    ).rejects.toThrow();
    await expect(
      db.insert(schema.contactInterest).values({ id: `cin_y${tag}`, organizationId: org, contactId: ct("B"), source: "manual" })
    ).rejects.toThrow();
    expect((await filas()).filter((f) => f.contactId === ct("B"))).toHaveLength(0);
  });

  it("aislamiento: ni un servicio ni un contacto de otra organización se pueden vincular", async () => {
    expect(await interes.registrarInteres(org, { contactId: ct("B"), serviceId: AJENO, source: "manual" })).toEqual({ ok: false, motivo: "target_not_found" });
    expect(await interes.registrarInteres(org, { contactId: ct("Z"), serviceId: S1, source: "manual" })).toEqual({ ok: false, motivo: "contact_not_found" });
    expect(await interes.registrarInteres(otra, { contactId: ct("Z"), serviceId: S1, source: "manual" })).toEqual({ ok: false, motivo: "target_not_found" });
    expect(await filas(otra)).toHaveLength(0);
    // Tampoco se LEE lo de otra organización.
    await interes.registrarInteres(otra, { contactId: ct("Z"), serviceId: AJENO, source: "manual" });
    expect(await interes.interesesDeContacto(org, ct("Z"))).toEqual([]);
    expect(await interes.interesesDeContacto(otra, ct("Z"))).toHaveLength(1);
  });

  it("anuncio: con flujo activo registra su servicio; sin flujo, con flujo apagado o sin id, nada", async () => {
    await interes.registrarInteresDeAnuncio({ organizationId: org, contactId: ct("B"), sourceId: AD_CON });
    await interes.registrarInteresDeAnuncio({ organizationId: org, contactId: ct("C"), sourceId: AD_INACTIVO });
    await interes.registrarInteresDeAnuncio({ organizationId: org, contactId: ct("C"), sourceId: `desconocido_${tag}` });
    await interes.registrarInteresDeAnuncio({ organizationId: org, contactId: ct("C"), sourceId: null });
    const b = await interes.interesesDeContacto(org, ct("B"));
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ serviceId: S2, nombre: "Corte", tipo: "servicio", source: "ad" });
    expect(await interes.interesesDeContacto(org, ct("C"))).toEqual([]);
    // Reentrega del mismo anuncio: idempotente.
    await interes.registrarInteresDeAnuncio({ organizationId: org, contactId: ct("B"), sourceId: AD_CON });
    expect(await interes.interesesDeContacto(org, ct("B"))).toHaveLength(1);
  });

  it("agente: registra lo que el cliente nombró (servicio u oferta) y nunca lanza ante un destino inválido", async () => {
    await interes.registrarInteresDelAgente({ organizationId: org, contactId: ct("C"), conversationId: `cv_C${tag}`, kind: "service", itemId: S1 });
    await interes.registrarInteresDelAgente({ organizationId: org, contactId: ct("C"), conversationId: `cv_C${tag}`, kind: "combo", itemId: COMBO });
    await expect(
      interes.registrarInteresDelAgente({ organizationId: org, contactId: ct("C"), conversationId: `cv_C${tag}`, kind: "service", itemId: "no_existe" })
    ).resolves.toBeUndefined();
    const c = await interes.interesesDeContacto(org, ct("C"));
    expect(c.map((i) => `${i.nombre}:${i.source}`).sort()).toEqual(["Barba:agent", "Combo Fresh:agent"]);
    expect(c.find((i) => i.nombre === "Combo Fresh")?.tipo).toBe("oferta");
  });

  it("manual: se marca y se quita; lo que vino de anuncio o agente no se borra por aquí", async () => {
    expect(await interes.marcarInteresManual(org, { contactId: ct("D"), serviceId: S2 })).toEqual({ ok: true, creado: true });
    expect(await interes.quitarInteresManual(org, { contactId: ct("D"), serviceId: S2 })).toBe(true);
    expect(await interes.quitarInteresManual(org, { contactId: ct("D"), serviceId: S2 })).toBe(false);
    // C tiene Barba por el agente: «quitar manual» no lo toca.
    expect(await interes.quitarInteresManual(org, { contactId: ct("C"), serviceId: S1 })).toBe(false);
    expect(await interes.quitarInteresManual(org, { contactId: ct("C"), serviceId: S1, comboId: COMBO })).toBe(false);
    expect((await interes.interesesDeContacto(org, ct("C"))).some((i) => i.serviceId === S1)).toBe(true);
  });

  it("segmentos: «preguntó por X y no agendó» usa el registro estructurado", async () => {
    // Estado: A → Barba (agente, manual) + Combo (agente) · B → Corte (anuncio) · C → Barba y Combo (agente).
    // C además canceló una cita de Corte (señal de respaldo); A agendó y asistió a Barba.
    await db.insert(schema.booking).values({ id: `bk_C${tag}`, organizationId: org, contactId: ct("C"), status: "cancelada", scheduledAt: hace(24 * 9), durationMinutes: 30, serviceId: S2 });
    await db.insert(schema.booking).values({ id: `bk_A${tag}`, organizationId: org, contactId: ct("A"), status: "realizada", scheduledAt: hace(24 * 9), durationMinutes: 30, serviceId: S1 });

    expect(ids(await preview({ servicioInteresId: S1 }))).toEqual([`A`, `C`]);
    expect(ids(await preview({ servicioInteresId: S1, agenda: "no_agendo" }))).toEqual([`C`]);
    expect(ids(await preview({ servicioInteresId: COMBO, agenda: "no_agendo" }))).toEqual([`C`]);
    // Corte: B por el registro del anuncio, C por la cita cancelada (la fuente de respaldo sigue valiendo).
    expect(ids(await preview({ servicioInteresId: S2 }))).toEqual([`B`, `C`]);
    expect(ids(await preview({ servicioInteresId: S2, agenda: "no_agendo" }))).toEqual([`B`, `C`]);
    // D marcó y quitó: ya no cuenta. Z es de otra organización: nunca aparece.
    expect(ids(await preview({ servicioInteresId: S2 }))).not.toContain("D");
    // «Les interesa Barba y NO la recibieron»: C sí, A no (ya la tomó).
    const barba = await preview({ servicioInteresId: S1, cliente: "no" });
    expect(ids(barba)).toEqual([`C`]);
  });

  it("la vista previa muestra de dónde sale el interés, y no escribe nada", async () => {
    const antes = (await filas()).length;
    const r = await preview({ servicioInteresId: S1 });
    const por = (c: string) => r.lista.items.find((i) => i.id === ct(c));
    expect(por("A")?.interes).toContain("Barba (cita, conversación, marcado a mano)");
    expect(por("C")?.interes).toBe("Barba (conversación), Combo Fresh (conversación), Corte (cita)");
    expect(por("B")).toBeUndefined();
    expect((await filas()).length).toBe(antes);
  });

  it("borrar un servicio borra su interés (no queda un registro huérfano) y no toca el resto", async () => {
    await db.delete(schema.service).where(eq(schema.service.id, S1));
    const quedan = await filas();
    expect(quedan.some((f) => f.serviceId === S1)).toBe(false);
    expect(quedan.some((f) => f.comboId === COMBO)).toBe(true);
    const n = await db.execute<{ n: number }>(sql`select count(*)::int as n from contact_interest where organization_id = ${org}`);
    expect(((n as unknown as { rows?: { n: number }[] }).rows ?? (n as unknown as { n: number }[]))[0]?.n).toBe(quedan.length);
  });
});
