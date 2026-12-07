import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Monedas — tarifas versionadas y cuota por plan (Super Admin) contra PostgreSQL REAL: cada cambio agrega UNA versión
 * (nunca edita), deja su rastro en la auditoría con quién y por qué, la programada no rige antes de su fecha, lo
 * inválido se rechaza sin tocar nada, y la cuota del plan se guarda sin pisar el resto de `features`.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("monedas: tarifas y cuota por plan (base real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let like: (typeof import("drizzle-orm"))["like"];
  let c: typeof import("@/server/credits");
  let sa: typeof import("@/server/super-admin/credits");
  let lib: typeof import("@/lib/credits");

  const tag = Date.now().toString(36);
  const adminId = `usr_p${tag}`;
  const planId = `plan_p${tag}`;
  const actor = () => ({ userId: adminId, email: `p.${tag}@example.com`, ip: "10.0.0.7" });
  const KEY = "wa.template.other";
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const note = (n: string) => `${tag} ${n}`;
  const auditRows = async (action: string) =>
    (await db.select().from(schema.superAdminAudit).where(eq(schema.superAdminAudit.actorUserId, adminId))).filter((a) => a.action === action);

  beforeAll(async () => {
    ({ eq, like } = await import("drizzle-orm"));
    const l = await import("@/lib/db");
    db = l.getDb();
    schema = l.schema;
    c = await import("@/server/credits");
    sa = await import("@/server/super-admin/credits");
    lib = await import("@/lib/credits");
    await db.insert(schema.user).values({ id: adminId, name: "Admin P", email: `p.${tag}@example.com` });
    await db.insert(schema.plan).values({
      id: planId,
      name: `Plan ${tag}`,
      slug: `pp${tag}`,
      priceMonthlyCents: 1000,
      features: { maxStaff: 3, channels: ["whatsapp"], modules: ["agenda"] },
      sortOrder: 9999,
    });
    vi.stubEnv("CREDITS", "on");
    await c.ensureDefaultRates();
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.creditRate).where(like(schema.creditRate.note, `${tag}%`));
    c.clearRateCache();
    await db.delete(schema.superAdminAudit).where(eq(schema.superAdminAudit.actorUserId, adminId));
    await db.delete(schema.plan).where(eq(schema.plan.id, planId));
    await db.delete(schema.user).where(eq(schema.user.id, adminId));
    vi.unstubAllEnvs();
  });

  it("agrega una versión vigente: el precio nuevo rige, la anterior queda en el historial y hay UNA fila de auditoría con quién y por qué", async () => {
    const before = await c.getRate(KEY);
    expect(before).not.toBeNull();
    const r = await c.setRateVersion(actor(), { key: KEY, amount: 250, note: note("calibración") });
    expect(r.status).toBe("applied");

    c.clearRateCache();
    expect(await c.priceFor(KEY)).toBe(250);
    expect((await c.getRate(KEY))?.amount).toBe(250);

    const all = await db.select().from(schema.creditRate).where(eq(schema.creditRate.key, KEY));
    expect(all.some((x) => x.id === before!.id && x.amount === before!.amount)).toBe(true); // la anterior NO se tocó
    const log = (await auditRows("credit_rate.set")).filter((a) => a.reason === note("calibración"));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorEmail: `p.${tag}@example.com`, ip: "10.0.0.7" });
    expect(log[0]!.before).toMatchObject({ key: KEY, amountUnits: before!.amount });
    expect(log[0]!.after).toMatchObject({ key: KEY, amountUnits: 250 });
  });

  it("el historial marca la vigente, la anterior y la programada; la programada NO cobra antes de su fecha", async () => {
    const when = new Date(Date.now() + 2 * DAY);
    expect((await c.setRateVersion(actor(), { key: KEY, amount: 900, effectiveFrom: when, note: note("programada") })).status).toBe("applied");

    c.clearRateCache();
    expect(await c.priceFor(KEY)).toBe(250); // sigue la vigente

    const hist = (await c.listRateHistory()).filter((h) => h.key === KEY);
    expect(hist.filter((h) => h.status === "current")).toHaveLength(1);
    expect(hist.find((h) => h.status === "current")?.amount).toBe(250);
    expect(hist.find((h) => h.status === "scheduled")?.amount).toBe(900);
    expect(hist.some((h) => h.status === "past")).toBe(true);
    // Y a partir de su fecha rige.
    expect((await c.getRate(KEY, new Date(when.getTime() + 1000)))?.amount).toBe(900);
  });

  it("lo inválido se rechaza SIN tocar nada: clave desconocida, monto, motivo y fechas", async () => {
    const rowsBefore = (await db.select().from(schema.creditRate)).length;
    const auditBefore = (await db.select().from(schema.superAdminAudit).where(eq(schema.superAdminAudit.actorUserId, adminId))).length;
    const ok = { key: KEY, amount: 100, note: note("x-valido") };
    expect((await c.setRateVersion(actor(), { ...ok, key: "ai.inventada" })).status).toBe("unknown_key");
    expect(await c.setRateVersion(actor(), { ...ok, amount: -1 })).toEqual({ status: "invalid", reason: "amount" });
    expect(await c.setRateVersion(actor(), { ...ok, amount: 1.5 })).toEqual({ status: "invalid", reason: "amount" });
    expect(await c.setRateVersion(actor(), { ...ok, amount: lib.PRICING_LIMITS.maxRateUnits + 1 })).toEqual({ status: "invalid", reason: "amount" });
    expect(await c.setRateVersion(actor(), { ...ok, note: "  a " })).toEqual({ status: "invalid", reason: "note" });
    expect(await c.setRateVersion(actor(), { ...ok, effectiveFrom: new Date(Date.now() - HOUR) })).toEqual({ status: "invalid", reason: "date" });
    expect(await c.setRateVersion(actor(), { ...ok, effectiveFrom: new Date(Date.now() + 400 * DAY) })).toEqual({ status: "invalid", reason: "date" });
    expect((await db.select().from(schema.creditRate)).length).toBe(rowsBefore);
    expect((await db.select().from(schema.superAdminAudit).where(eq(schema.superAdminAudit.actorUserId, adminId))).length).toBe(auditBefore);
  });

  it("dos versiones que empiezan en el mismo instante: la segunda es `duplicate` y no deja auditoría", async () => {
    const at = new Date(Date.now() + 5 * DAY);
    expect((await c.setRateVersion(actor(), { key: KEY, amount: 400, effectiveFrom: at, note: note("dup-1") })).status).toBe("applied");
    expect((await c.setRateVersion(actor(), { key: KEY, amount: 500, effectiveFrom: at, note: note("dup-2") })).status).toBe("duplicate");
    expect((await auditRows("credit_rate.set")).filter((a) => a.reason === note("dup-2"))).toHaveLength(0);
  });

  it("cada versión agregada tiene su fila de auditoría (ni una más, ni una menos)", async () => {
    const versions = (await db.select().from(schema.creditRate).where(like(schema.creditRate.note, `${tag}%`))).length;
    const audits = (await auditRows("credit_rate.set")).length;
    expect(audits).toBe(versions);
  });

  it("con CREDITS apagada no se agrega nada", async () => {
    vi.stubEnv("CREDITS", "");
    const n = (await db.select().from(schema.creditRate)).length;
    expect(await c.setRateVersion(actor(), { key: KEY, amount: 100, note: note("apagada") })).toEqual({ status: "disabled" });
    expect((await db.select().from(schema.creditRate)).length).toBe(n);
    vi.stubEnv("CREDITS", "on");
  });

  it("por el servicio del panel: monedas con decimales → unidades, y los errores salen con su código", async () => {
    const ok = await sa.rateSet(actor(), { key: KEY, coins: 2.75, note: note("panel") });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.rate).toMatchObject({ key: KEY, amount: 275, status: "current", label: lib.RATE_LABELS[KEY] });
    expect(await sa.rateSet(actor(), { key: "no.existe", coins: 1, note: note("zz") })).toMatchObject({ ok: false, status: 404, code: "unknown_rate" });
    expect(await sa.rateSet(actor(), { key: KEY, coins: 1, note: note("zz"), effectiveFrom: new Date(Date.now() - DAY).toISOString() })).toMatchObject({ ok: false, status: 422, code: "invalid_date" });
    const overview = await sa.ratesOverview();
    expect(overview.filter((r) => r.key === KEY && r.status === "current")).toHaveLength(1);
  });

  describe("cuota mensual por plan", () => {
    it("un plan sin `monthlyCoins` ni valor provisional no mide (origen «none»)", async () => {
      const p = (await c.listPlanQuotas()).find((x) => x.id === planId);
      expect(p).toMatchObject({ explicit: null, effective: 0, source: "none" });
    });

    it("guarda la cuota SIN pisar el resto de las características del plan y deja la auditoría", async () => {
      const r = await c.setPlanQuota(actor(), planId, 150_000, note("cuota"));
      expect(r.status).toBe("updated");
      const [row] = await db.select().from(schema.plan).where(eq(schema.plan.id, planId));
      expect(row!.features).toMatchObject({ monthlyCoins: 150_000, maxStaff: 3, channels: ["whatsapp"], modules: ["agenda"] });
      expect(lib.quotaForPlan({ slug: row!.slug, features: row!.features })).toBe(150_000);

      const log = (await auditRows("credit_plan_quota.set")).filter((a) => a.reason === note("cuota"));
      expect(log).toHaveLength(1);
      expect(log[0]!.before).toMatchObject({ planId, monthlyCoins: null });
      expect(log[0]!.after).toMatchObject({ planId, monthlyCoins: 150_000 });
      expect((await c.listPlanQuotas()).find((x) => x.id === planId)).toMatchObject({ explicit: 150_000, effective: 150_000, source: "plan" });
    });

    it("el mismo valor no cambia nada ni audita; «sin tope» = -1", async () => {
      const n = (await auditRows("credit_plan_quota.set")).length;
      expect((await c.setPlanQuota(actor(), planId, 150_000)).status).toBe("nothing");
      expect((await auditRows("credit_plan_quota.set")).length).toBe(n);

      const un = await sa.planQuotaUpdate(actor(), planId, { unlimited: true });
      expect(un).toMatchObject({ ok: true, changed: true, plan: { effective: lib.UNLIMITED, source: "plan" } });
      const back = await sa.planQuotaUpdate(actor(), planId, { coins: 12.5 });
      expect(back).toMatchObject({ ok: true, changed: true, plan: { explicit: 1250, effective: 1250 } });
    });

    it("rechaza lo inválido y un plan que no existe", async () => {
      expect((await c.setPlanQuota(actor(), planId, 1.5)).status).toBe("invalid");
      expect((await c.setPlanQuota(actor(), planId, -2)).status).toBe("invalid");
      expect((await c.setPlanQuota(actor(), planId, lib.PRICING_LIMITS.maxQuotaUnits + 1)).status).toBe("invalid");
      expect((await c.setPlanQuota(actor(), "plan_no_existe", 100)).status).toBe("not_found");
      expect(await sa.planQuotaUpdate(actor(), "plan_no_existe", { coins: 1 })).toMatchObject({ ok: false, status: 404 });
      const [row] = await db.select().from(schema.plan).where(eq(schema.plan.id, planId));
      expect(row!.features.monthlyCoins).toBe(1250); // lo último válido quedó intacto
    });
  });
});
