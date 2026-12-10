import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * 0117 contra PostgreSQL REAL (`pnpm test:db`): «El agente espera a que este flujo termine». `esperaPorAutomatizacion`
 * retiene al agente mientras una ejecución `running`/`waiting` de un flujo ENCENDIDO con la opción siga en marcha con
 * el contacto (hasta 10 min). Crea y borra su propia organización.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("retención del agente por flujo (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let espera: typeof import("@/server/ai/automation-priority")["esperaPorAutomatizacion"];

  const tag = Date.now().toString(36);
  const org = `org_rt_${tag}`;
  const NOW = new Date();
  const hace = (ms: number) => new Date(NOW.getTime() - ms);
  let n = 0;

  async function flow(opts: { hold: boolean; active?: boolean }) {
    const id = `aut_rt_${tag}_${++n}`;
    await db.insert(schema.automationFlow).values({
      id,
      organizationId: org,
      name: `F${n}`,
      triggerType: "ad_referral",
      active: opts.active ?? true,
      holdAgent: opts.hold,
    });
    return id;
  }
  async function cliente(isTest = false) {
    const k = `${tag}_${++n}`;
    const contactId = `ct_rt_${k}`;
    const conversationId = `cv_rt_${k}`;
    const wa = `5215600${String(n).padStart(6, "0")}`;
    await db.insert(schema.contact).values({ id: contactId, organizationId: org, name: `C${n}`, waIdentity: wa, phone: wa });
    await db.insert(schema.conversation).values({ id: conversationId, organizationId: org, contactId, isTest, lastInboundAt: NOW });
    return { contactId, conversationId };
  }
  async function corrida(flowId: string, contactId: string, status: "running" | "waiting" | "completed" | "failed" | "cancelled", edadMs = 1_000) {
    await db.insert(schema.automationRun).values({
      id: `arn_rt_${tag}_${++n}`,
      organizationId: org,
      flowId,
      contactId,
      status,
      dedupeKey: `k${n}`,
      startedAt: hace(edadMs),
    });
  }

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    ({ esperaPorAutomatizacion: espera } = await import("@/server/ai/automation-priority"));
    await db.insert(schema.organization).values({ id: org, name: `Retención ${tag}`, slug: `rt-${tag}` });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  it("el flujo con la opción, en marcha con el contacto, retiene al agente y no gasta el tope de las tareas", async () => {
    const f = await flow({ hold: true });
    const c = await cliente();
    await corrida(f, c.contactId, "running");
    expect(await espera(c.conversationId, 0, NOW)).toMatchObject({ esperar: true, retencion: true });
    // Aunque ya hubiera agotado los 90 s de las tareas, la retención sigue (tiene su propio tope).
    expect(await espera(c.conversationId, 10 * 60_000, NOW)).toMatchObject({ esperar: true, retencion: true });
  });

  it("esperando la respuesta del cliente (`waiting`) también retiene", async () => {
    const f = await flow({ hold: true });
    const c = await cliente();
    await corrida(f, c.contactId, "waiting");
    expect(await espera(c.conversationId, 0, NOW)).toMatchObject({ esperar: true, retencion: true });
  });

  it("sin la opción, o con el flujo apagado, el agente habla como siempre", async () => {
    const sin = await flow({ hold: false });
    const apagado = await flow({ hold: true, active: false });
    const c = await cliente();
    await corrida(sin, c.contactId, "running");
    await corrida(apagado, c.contactId, "running");
    expect(await espera(c.conversationId, 0, NOW)).toEqual({ esperar: false });
  });

  it("terminada (completada, fallida o cancelada) la ejecución libera al agente", async () => {
    const f = await flow({ hold: true });
    const c = await cliente();
    for (const st of ["completed", "failed", "cancelled"] as const) await corrida(f, c.contactId, st);
    expect(await espera(c.conversationId, 0, NOW)).toEqual({ esperar: false });
  });

  it("tope de 10 minutos: una ejecución colgada deja de retener", async () => {
    const f = await flow({ hold: true });
    const c = await cliente();
    await corrida(f, c.contactId, "running", 11 * 60_000);
    expect(await espera(c.conversationId, 0, NOW)).toEqual({ esperar: false });
  });

  it("aislamiento: la ejecución de OTRO contacto no retiene a este, y el Laboratorio nunca espera", async () => {
    const f = await flow({ hold: true });
    const otro = await cliente();
    const yo = await cliente();
    const lab = await cliente(true);
    await corrida(f, otro.contactId, "running");
    await corrida(f, lab.contactId, "running");
    expect(await espera(yo.conversationId, 0, NOW)).toEqual({ esperar: false });
    expect(await espera(lab.conversationId, 0, NOW)).toEqual({ esperar: false });
  });
});
