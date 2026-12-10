import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * A3 contra PostgreSQL REAL (`pnpm test:db`): `rafagaDe` (despacho al cerebro externo) trae un entrante «debido»
 * aunque exista un saliente posterior, salvo que ese saliente lo haya escrito una PERSONA. Una automatización
 * (`origin = 'automation'`, p. ej. el saludo por anuncio) o la IA no lo saldan. Crea y borra su propia organización.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("rafagaDe: quién salda un mensaje pendiente", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let rafagaDe: typeof import("@/server/brains/deliver")["rafagaDe"];

  const tag = Date.now().toString(36);
  const org = `org_raf_${tag}`;
  const contactId = `ct_raf_${tag}`;
  const convId = `cv_raf_${tag}`;
  const entrante = `msg_raf_in_${tag}`;
  const base = Date.now() - 10 * 60_000;
  const en = (min: number) => new Date(base + min * 60_000);

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    ({ rafagaDe } = await import("@/server/brains/deliver"));
    await db.insert(schema.organization).values({ id: org, name: `Ráfaga ${tag}`, slug: `raf-${tag}` });
    await db.insert(schema.contact).values({ id: contactId, organizationId: org, name: "Cliente", waIdentity: `raf-${tag}` });
    await db.insert(schema.conversation).values({ id: convId, organizationId: org, contactId });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  async function escenario(origin: "operator" | "automation" | "manual" | "template" | "ai" | null) {
    await db.delete(schema.message).where(eq(schema.message.conversationId, convId));
    await db.insert(schema.message).values({
      id: entrante,
      organizationId: org,
      conversationId: convId,
      direction: "in",
      text: "Hola, ¿precio?",
      createdAt: en(0),
    });
    if (origin) {
      await db.insert(schema.message).values({
        id: `msg_raf_out_${origin}_${tag}`,
        organizationId: org,
        conversationId: convId,
        direction: "out",
        text: "respuesta",
        origin,
        aiGenerated: origin === "ai",
        createdAt: en(1),
      });
    }
  }
  const ids = async () => (await rafagaDe(org, convId, [entrante])).map((m) => m.id);

  it("sin saliente: el entrante va en la ráfaga", async () => {
    await escenario(null);
    expect(await ids()).toEqual([entrante]);
  });

  it("un saludo de automatización DESPUÉS del entrante no lo salda: se sigue despachando", async () => {
    await escenario("automation");
    expect(await ids()).toEqual([entrante]);
  });

  it("la propia IA tampoco lo salda", async () => {
    await escenario("ai");
    expect(await ids()).toEqual([entrante]);
  });

  it.each(["operator", "manual", "template"] as const)("una persona (%s) SÍ lo salda: no se despacha", async (origin) => {
    await escenario(origin);
    expect(await ids()).toEqual([]);
  });

  it("sin «debidos» la ráfaga sigue el criterio de siempre (tras el último saliente)", async () => {
    await escenario("automation");
    expect((await rafagaDe(org, convId)).map((m) => m.id)).toEqual([]);
  });
});
