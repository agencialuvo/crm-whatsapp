import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Monedas — el indicador de la cabecera y la asignación manual, contra PostgreSQL REAL: el saldo ligero respeta cada
 * organización y no crea cuentas; el ajuste manual de Super Admin funciona aunque la organización aún no tenga cuenta
 * (la crea) y en cualquiera de las dos bolsas; y el atajo del aviso no arma el resumen cuando no hace falta.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("indicador de monedas y asignación manual (base real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let c: typeof import("@/server/credits");
  let sum: typeof import("@/server/saas/credits-summary");
  let sa: typeof import("@/server/super-admin/credits");

  const tag = Date.now().toString(36);
  const org = (n: string) => `org_b${n}${tag}`;
  const ids = ["b1", "b2", "b3", "b4"].map(org);
  const admin = { userId: "" };
  const P1 = new Date("2026-11-01T00:00:00.000Z");
  const P1_END = new Date("2026-12-01T00:00:00.000Z");
  const accounts = async (o: string) => (await db.select().from(schema.creditAccount).where(eq(schema.creditAccount.organizationId, o))).length;

  beforeAll(async () => {
    vi.stubEnv("CREDITS", "on");
    ({ eq } = await import("drizzle-orm"));
    const l = await import("@/lib/db");
    db = l.getDb();
    schema = l.schema;
    c = await import("@/server/credits");
    sum = await import("@/server/saas/credits-summary");
    sa = await import("@/server/super-admin/credits");
    for (const id of ids) await db.insert(schema.organization).values({ id, name: `Org ${id}`, slug: id.toLowerCase() });
    await c.ensureDefaultRates();
  }, 60_000);

  beforeEach(() => c.clearRateCache());

  afterAll(async () => {
    if (!db) return;
    for (const id of ids) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  });

  it("sin cuenta: `metered: false` y NO crea la cuenta (leer el indicador no escribe)", async () => {
    const o = org("b1");
    expect(await sum.creditBadge(o)).toEqual({ enabled: true, metered: false, unlimited: false, total: 0, cutEnabled: false, turnCost: 0 });
    expect(await accounts(o)).toBe(0);
    expect(await sum.avisoMonedasDe(o)).toBeNull();
    expect(await accounts(o)).toBe(0);
  });

  it("asignación manual en una organización SIN cuenta: crea la cuenta y el indicador ya muestra el saldo", async () => {
    const o = org("b1");
    const r = await sa.applyCreditsAction(admin, o, { action: "adjust", bucket: "topup", coins: 50, note: "Pago por transferencia", requestId: `req-${tag}-1` });
    expect(r).toEqual({ ok: true, duplicate: false });
    expect(await accounts(o)).toBe(1);
    expect(await sum.creditBadge(o)).toMatchObject({ enabled: true, metered: true, unlimited: false, total: 5_000, cutEnabled: false });
    // La pantalla del cliente también la ve, con el saldo en la bolsa de recargas.
    const s = await sum.creditSummary(o);
    if (!s.enabled) throw new Error("x");
    expect(s).toMatchObject({ metered: true, topupBalance: 5_000, planBalance: 0, total: 5_000 });
  });

  it("el mismo ajuste reenviado (mismo requestId) no suma dos veces", async () => {
    const o = org("b1");
    const r = await sa.applyCreditsAction(admin, o, { action: "adjust", bucket: "topup", coins: 50, note: "Pago por transferencia", requestId: `req-${tag}-1` });
    expect(r).toEqual({ ok: true, duplicate: true });
    expect((await sum.creditBadge(o) as { total: number }).total).toBe(5_000);
  });

  it("las dos bolsas: la cuota del plan suma, y restar de más se rechaza con su mensaje sin tocar el saldo", async () => {
    const o = org("b2");
    expect(await sa.applyCreditsAction(admin, o, { action: "adjust", bucket: "plan", coins: 20, note: "Cortesía del mes", requestId: `req-${tag}-2` })).toEqual({ ok: true, duplicate: false });
    expect(await sa.applyCreditsAction(admin, o, { action: "adjust", bucket: "topup", coins: 5, note: "Recarga", requestId: `req-${tag}-3` })).toEqual({ ok: true, duplicate: false });
    expect(await sum.creditBadge(o)).toMatchObject({ total: 2_500 });
    const rejected = await sa.applyCreditsAction(admin, o, { action: "adjust", bucket: "plan", coins: -30, note: "Error", requestId: `req-${tag}-4` });
    expect(rejected).toMatchObject({ ok: false, status: 422, code: "plan_would_be_negative" });
    expect(await sum.creditBadge(o)).toMatchObject({ total: 2_500 });
    // Las recargas sí pueden quedar en deuda (un gasto ya hecho siempre se registra).
    expect(await sa.applyCreditsAction(admin, o, { action: "adjust", bucket: "topup", coins: -10, note: "Ajuste", requestId: `req-${tag}-5` })).toEqual({ ok: true, duplicate: false });
    expect(await sum.creditBadge(o)).toMatchObject({ total: 1_500 });
  });

  it("organizaciones aisladas: lo asignado a una no aparece en el indicador de otra", async () => {
    expect(await sum.creditBadge(org("b3"))).toMatchObject({ metered: false, total: 0 });
    expect(await sum.creditBadge(org("b1"))).toMatchObject({ metered: true, total: 5_000 });
    expect(await sum.creditBadge(org("b2"))).toMatchObject({ metered: true, total: 1_500 });
  });

  it("con el corte activo trae el costo del turno; sin tope no; en sombra tampoco hace falta", async () => {
    const o = org("b4");
    await c.grantPeriodQuota({ organizationId: o, subscriptionId: `sub_${o}`, periodStart: P1, periodEnd: P1_END, units: 10_000 });
    expect(await sum.creditBadge(o)).toMatchObject({ cutEnabled: false, turnCost: 0, total: 10_000 });
    await c.configureCut({ organizationId: o, cutEnabled: true });
    expect(await sum.creditBadge(o)).toMatchObject({ cutEnabled: true, turnCost: 100, total: 10_000 });
    expect(await sum.avisoMonedasDe(o)).toBeNull(); // con saldo, sin franja
    await c.grantPeriodQuota({ organizationId: o, subscriptionId: `sub_${o}`, periodStart: P1, periodEnd: P1_END, units: -1 });
    expect(await sum.creditBadge(o)).toMatchObject({ unlimited: true, turnCost: 0 });
  });

  it("solo lee: pedir el indicador no cambia el libro", async () => {
    const o = org("b1");
    const n = async () => (await db.select().from(schema.creditLedger).where(eq(schema.creditLedger.organizationId, o))).length;
    const antes = await n();
    await sum.creditBadge(o);
    await sum.avisoMonedasDe(o);
    expect(await n()).toBe(antes);
  });

  it("con CREDITS apagada: `enabled: false` sin tocar la base", async () => {
    vi.stubEnv("CREDITS", "");
    expect(await sum.creditBadge(org("b1"))).toEqual({ enabled: false });
    vi.stubEnv("CREDITS", "on");
  });
});
