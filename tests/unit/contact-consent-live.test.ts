import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Permiso de WhatsApp (`whatsapp_consent_*`) contra PostgreSQL REAL (`pnpm test:db`): el PATCH de la ficha y la importación
 * de contactos con permiso por lote. Solo dueño/administrador; nunca pisa un permiso anterior; aislado por organización.
 * Crea sus organizaciones y las borra al final (cascade). La sesión es simulada; la base es real.
 */
const live = process.env.RUN_DB_TESTS === "1";
const session = vi.hoisted(() => ({ role: "owner", organizationId: "", userId: "" }));
vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  requireSession: async () => ({ ...session }),
  getSessionOrNull: async () => ({ ...session }),
}));

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("permiso de WhatsApp: ficha e importación contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let patch: typeof import("@/app/api/contacts/[id]/route");
  let imp: typeof import("@/app/api/contacts/import/route");

  const tag = Date.now().toString(36);
  const org = `org_pc${tag}`;
  const otra = `org_pd${tag}`;
  const usr = `usr_pc${tag}`;
  const num = (n: number) => `51977${String(Date.now()).slice(-4)}${String(n).padStart(2, "0")}`;
  const P = { a: num(1), b: num(2), c: num(3), d: num(4) };
  const cid = (k: string) => `ct_${k}${tag}`;

  const req = (url: string, method: string, body: unknown) =>
    new Request(`https://x${url}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const fila = async (id: string) => (await db.select().from(schema.contact).where(eq(schema.contact.id, id)))[0]!;
  const porTel = async (o: string, phone: string) =>
    (await db.select().from(schema.contact)).find((c) => c.organizationId === o && c.phone === phone);

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    patch = await import("@/app/api/contacts/[id]/route");
    imp = await import("@/app/api/contacts/import/route");
    await db.insert(schema.organization).values([
      { id: org, name: `Permiso ${tag}` },
      { id: otra, name: `Permiso otra ${tag}` },
    ]);
    await db.insert(schema.user).values({ id: usr, name: "Dueño", email: `${usr}@test.local`, emailVerified: true } as never);
    for (const [k, o] of [["x", org], ["y", otra]] as const) {
      await db.insert(schema.contact).values({ id: cid(k), organizationId: o, waIdentity: num(10 + (k === "x" ? 0 : 1)), phone: num(10 + (k === "x" ? 0 : 1)), name: `C ${k}` } as never);
    }
  });
  beforeEach(() => {
    session.role = "owner";
    session.organizationId = org;
    session.userId = usr;
  });
  afterAll(async () => {
    if (!db) return;
    for (const o of [org, otra]) await db.delete(schema.organization).where(eq(schema.organization.id, o));
    await db.delete(schema.user).where(eq(schema.user.id, usr));
  });

  it("PATCH: el dueño registra el permiso con su origen y quién lo registró; null lo retira", async () => {
    const res = await patch.PATCH(req("/api/contacts/x", "PATCH", { whatsappConsent: "presencial" }), ctx(cid("x")));
    expect(res.status).toBe(200);
    const c = await fila(cid("x"));
    expect(c.whatsappConsentSource).toBe("presencial");
    expect(c.whatsappConsentBy).toBe(usr);
    expect(c.whatsappConsentAt).toBeInstanceOf(Date);
    const body = (await res.json()) as { contact: { whatsappConsentSource: string } };
    expect(body.contact.whatsappConsentSource).toBe("presencial");

    await patch.PATCH(req("/api/contacts/x", "PATCH", { whatsappConsent: null }), ctx(cid("x")));
    const r = await fila(cid("x"));
    expect([r.whatsappConsentAt, r.whatsappConsentSource, r.whatsappConsentBy]).toEqual([null, null, null]);
  });

  it("PATCH: quien no configura recibe 403 y NO se escribe nada (ni el nombre que venía en el mismo cuerpo)", async () => {
    session.role = "member";
    const res = await patch.PATCH(req("/api/contacts/x", "PATCH", { name: "Cambiado", whatsappConsent: "mensaje" }), ctx(cid("x")));
    expect(res.status).toBe(403);
    const c = await fila(cid("x"));
    expect(c.name).toBe("C x");
    expect(c.whatsappConsentAt).toBeNull();
    // Cambiar solo el nombre sí lo puede.
    expect((await patch.PATCH(req("/api/contacts/x", "PATCH", { name: "Otro nombre" }), ctx(cid("x")))).status).toBe(200);
  });

  it("PATCH: un valor inventado es 4xx y el contacto de otra organización es 404", async () => {
    expect((await patch.PATCH(req("/api/contacts/x", "PATCH", { whatsappConsent: "porque_si" }), ctx(cid("x")))).status).toBeGreaterThanOrEqual(400);
    const res = await patch.PATCH(req("/api/contacts/y", "PATCH", { whatsappConsent: "otro" }), ctx(cid("y")));
    expect(res.status).toBe(404);
    expect((await fila(cid("y"))).whatsappConsentAt).toBeNull();
  });

  it("importar con permiso: los nuevos lo traen; a un existente sin permiso se le registra; al que ya lo tenía no se le pisa", async () => {
    // b ya existe SIN permiso; c ya existe CON permiso «otro» (de hace tiempo).
    const antes = new Date("2025-01-01T00:00:00Z");
    for (const [k, p, consent] of [["b", P.b, false], ["c", P.c, true]] as const) {
      await db.insert(schema.contact).values({
        id: cid(k), organizationId: org, waIdentity: p, phone: p, name: `Previo ${k}`,
        ...(consent ? { whatsappConsentAt: antes, whatsappConsentSource: "otro", whatsappConsentBy: null } : {}),
      } as never);
    }
    const res = await imp.POST(
      req("/api/contacts/import", "POST", {
        contacts: [{ name: "Ana", phone: P.a }, { name: "Beto", phone: P.b }, { name: "Cleo", phone: P.c }],
        whatsappConsent: "formulario",
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ created: 1, existing: 2, consented: 2 }); // Ana (nueva) + Beto (existente sin permiso)
    const a = await porTel(org, P.a);
    expect(a).toMatchObject({ whatsappConsentSource: "formulario", whatsappConsentBy: usr });
    expect((await porTel(org, P.b))?.whatsappConsentSource).toBe("formulario");
    const c = await porTel(org, P.c);
    expect(c?.whatsappConsentSource).toBe("otro"); // intacto
    expect(c?.whatsappConsentAt?.toISOString()).toBe(antes.toISOString());
  });

  it("importar SIN permiso no registra ninguno, y quien no configura no puede mandarlo (403, sin crear nada)", async () => {
    const res = await imp.POST(req("/api/contacts/import", "POST", { contacts: [{ name: "Dani", phone: P.d }] }));
    expect(await res.json()).toMatchObject({ created: 1, consented: 0 });
    expect((await porTel(org, P.d))?.whatsappConsentAt).toBeNull();

    session.role = "member";
    const nuevo = num(50);
    const r2 = await imp.POST(req("/api/contacts/import", "POST", { contacts: [{ name: "Eva", phone: nuevo }], whatsappConsent: "presencial" }));
    expect(r2.status).toBe(403);
    expect(await porTel(org, nuevo)).toBeUndefined();
    // Sin pedir permiso, un miembro sigue pudiendo importar como siempre.
    expect((await imp.POST(req("/api/contacts/import", "POST", { contacts: [{ name: "Eva", phone: nuevo }] }))).status).toBe(200);
  });

  it("importar con permiso no toca a un contacto con el mismo teléfono en OTRA organización", async () => {
    const compartido = num(60);
    await db.insert(schema.contact).values({ id: cid("z"), organizationId: otra, waIdentity: compartido, phone: compartido, name: "Ajeno" } as never);
    await imp.POST(req("/api/contacts/import", "POST", { contacts: [{ name: "Fer", phone: compartido }], whatsappConsent: "mensaje" }));
    expect((await fila(cid("z"))).whatsappConsentAt).toBeNull();
    expect((await porTel(org, compartido))?.whatsappConsentSource).toBe("mensaje");
  });

  it("una promoción alcanza a los importados con permiso y deja fuera a los que no (misma regla que las campañas)", async () => {
    const { calcularVistaPrevia } = await import("@/server/segments/vista-previa");
    const { vistaPreviaSchema } = await import("@/lib/segments/filtros");
    const r = await calcularVistaPrevia(org, vistaPreviaSchema.parse({ filtros: { modo: "plantilla" }, exigirConsentimiento: true, porPagina: 100 }));
    const por = (tel: string) => r.lista.items.find((i) => i.telefono?.replace(/\D/g, "") === tel);
    expect(por(P.a)?.estado).toBe("listo"); // importada con permiso
    expect(por(P.d)?.estado).toBe("excluido"); // importada sin permiso
    expect(por(P.d)?.motivo).toBe("no_consent");
  });
});
