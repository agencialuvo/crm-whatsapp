import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * A3 contra PostgreSQL REAL (`pnpm test:db`): `revalidarTurno` solo da por atendido el entrante cuando
 * contestó una PERSONA (operador, eco del teléfono, plantilla a mano). Una automatización (`origin =
 * 'automation'`) o la propia IA no cuentan. Crea y borra su propia organización.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("revalidarTurno: quién cuenta como persona", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let revalidarTurno: typeof import("@/server/ai/turn-guard")["revalidarTurno"];

  const tag = Date.now().toString(36);
  const org = `org_per_${tag}`;
  const contactId = `ct_per_${tag}`;
  const convId = `cv_per_${tag}`;
  const desde = new Date(Date.now() - 60_000);

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    ({ revalidarTurno } = await import("@/server/ai/turn-guard"));
    await db.insert(schema.organization).values({ id: org, name: `Persona ${tag}`, slug: `per-${tag}` });
    await db.insert(schema.contact).values({ id: contactId, organizationId: org, name: "Cliente", waIdentity: `per-${tag}` });
    await db.insert(schema.conversation).values({ id: convId, organizationId: org, contactId });
    await db.insert(schema.agentProfile).values({ id: `ap_per_${tag}`, organizationId: org, name: "Ana", enabled: true });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  async function saliente(origin: "operator" | "automation" | "manual" | "template" | "ai") {
    const id = `msg_per_${origin}_${tag}`;
    await db.insert(schema.message).values({
      id,
      organizationId: org,
      conversationId: convId,
      direction: "out",
      text: "x",
      origin,
      aiGenerated: origin === "ai",
    });
    return id;
  }
  async function limpiar() {
    await db.delete(schema.message).where(eq(schema.message.conversationId, convId));
  }

  it("sin salientes posteriores: sigue vigente", async () => {
    await limpiar();
    expect(await revalidarTurno({ organizationId: org, conversationId: convId, desde })).toEqual({ ok: true });
  });

  it.each(["automation", "ai"] as const)("un saliente %s NO cancela el turno", async (origin) => {
    await limpiar();
    await saliente(origin);
    expect(await revalidarTurno({ organizationId: org, conversationId: convId, desde })).toEqual({ ok: true });
  });

  it.each(["operator", "manual", "template"] as const)("un saliente %s SÍ lo cancela", async (origin) => {
    await limpiar();
    await saliente(origin);
    const r = await revalidarTurno({ organizationId: org, conversationId: convId, desde });
    expect(r).toEqual({ ok: false, motivo: "persona_respondio" });
  });
});
