import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * A1 contra PostgreSQL REAL (`pnpm test:db`): el aviso AGREGADO de «el agente no pudo responder». Uno solo
 * mientras siga sin leer (se actualiza el conteo), otro cuando el anterior ya se leyó, y el conteo no incluye
 * las conversaciones del Laboratorio ni las que se traspasaron por otro motivo.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("avisarAgenteSinRespuesta", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let avisar: (typeof import("@/server/ai/outage"))["avisarAgenteSinRespuesta"];

  const tag = Date.now().toString(36);
  const org = `org_out_${tag}`;
  let seq = 0;

  const avisos = () =>
    db.select().from(schema.notifications).where(eq(schema.notifications.organizationId, org));

  async function conversacion(over: { reason?: "error" | "cliente"; isTest?: boolean; viejo?: boolean }) {
    const n = ++seq;
    await db.insert(schema.contact).values({ id: `ct_out_${tag}_${n}`, organizationId: org, name: `C${n}`, waIdentity: `out-${tag}-${n}` });
    await db.insert(schema.conversation).values({
      id: `cv_out_${tag}_${n}`,
      organizationId: org,
      contactId: `ct_out_${tag}_${n}`,
      isTest: over.isTest ?? false,
      handoffReason: over.reason ?? "error",
      handoffAt: new Date(Date.now() - (over.viejo ? 3 * 3_600_000 : 1000)),
    });
  }

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    ({ avisarAgenteSinRespuesta: avisar } = await import("@/server/ai/outage"));
    await db.insert(schema.organization).values({ id: org, name: `Outage ${tag}`, slug: `out-${tag}` });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  it("crea UN aviso de sistema que lleva a Ajustes → IA", async () => {
    await conversacion({});
    await avisar(org);
    const a = await avisos();
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ category: "sistema", link: "/ajustes/ia", isRead: false });
    expect(a[0]!.message).toContain("1 conversación pasó");
  });

  it("con otro traspaso, NO duplica: actualiza el conteo del mismo aviso", async () => {
    await conversacion({});
    await conversacion({});
    await avisar(org);
    const a = await avisos();
    expect(a).toHaveLength(1);
    expect(a[0]!.message).toContain("3 conversaciones pasaron");
  });

  it("no cuenta el Laboratorio, otros motivos ni traspasos de hace horas", async () => {
    await conversacion({ isTest: true });
    await conversacion({ reason: "cliente" });
    await conversacion({ viejo: true });
    await avisar(org);
    expect((await avisos())[0]!.message).toContain("3 conversaciones pasaron");
  });

  it("si el aviso ya se leyó, crea uno nuevo", async () => {
    await db.update(schema.notifications).set({ isRead: true }).where(eq(schema.notifications.organizationId, org));
    await avisar(org);
    const a = await avisos();
    expect(a).toHaveLength(2);
    expect(a.filter((x) => !x.isRead)).toHaveLength(1);
  });
});
