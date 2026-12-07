import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Monedas — rutas de tarifas y cuota por plan (sin base real): solo Super Admin (401 / 404 / 403), cuerpo validado
 * ANTES de llegar al servicio, y cada resultado del servicio con su código. Más los contratos Zod.
 */

let session: { user: { id: string } } | null = null;
const selectQueue: unknown[][] = [];
const ratesOverview = vi.fn();
const rateSet = vi.fn();
const planQuotasOverview = vi.fn();
const planQuotaUpdate = vi.fn();

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); }, redirect: () => { throw new Error("redirect"); } }));
vi.mock("@/lib/auth", () => ({ getAuth: () => ({ api: { getSession: async () => session } }) }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true }), clientIp: () => "10.1.1.1" }));
vi.mock("@/server/super-admin/credits", () => ({ ratesOverview, rateSet, planQuotasOverview, planQuotaUpdate }));

function chain(rows: unknown[]) {
  const c: Record<string, unknown> = {};
  for (const m of ["from", "where", "limit", "orderBy"]) c[m] = () => c;
  (c as { then: unknown }).then = (resolve: (v: unknown) => void) => Promise.resolve(rows).then(resolve);
  return c;
}
vi.mock("@/lib/db", () => ({
  getDb: () => ({ select: () => chain(selectQueue.shift() ?? []) }),
  schema: new Proxy({}, { get: (_t, table) => new Proxy({}, { get: (_t2, col) => `${String(table)}.${String(col)}` }) }),
}));

const asSuperAdmin = () => {
  session = { user: { id: "u1" } };
  selectQueue.push([{ isSuperAdmin: true, twoFactorEnabled: true, email: "a@x.test", name: "Ada" }], [{ id: "m1" }]);
};
const send = (method: string, body?: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const planCtx = (planId = "plan_1") => ({ params: Promise.resolve({ planId }) });

let ratesRoute: typeof import("@/app/api/super-admin/credits/rates/route");
let plansRoute: typeof import("@/app/api/super-admin/credits/plans/route");
let planRoute: typeof import("@/app/api/super-admin/credits/plans/[planId]/route");

beforeAll(async () => {
  ratesRoute = await import("@/app/api/super-admin/credits/rates/route");
  plansRoute = await import("@/app/api/super-admin/credits/plans/route");
  planRoute = await import("@/app/api/super-admin/credits/plans/[planId]/route");
}, 60_000);

beforeEach(() => {
  session = null;
  selectQueue.length = 0;
  for (const f of [ratesOverview, rateSet, planQuotasOverview, planQuotaUpdate]) f.mockReset();
});

const url = "https://x/api/super-admin/credits";
const llamadas = {
  "GET rates": () => ratesRoute.GET(new Request(`${url}/rates`)),
  "POST rates": () => ratesRoute.POST(new Request(`${url}/rates`, send("POST", { key: "ai.turn", coins: 1, note: "motivo" }))),
  "GET plans": () => plansRoute.GET(new Request(`${url}/plans`)),
  "PATCH plans/:id": () => planRoute.PATCH(new Request(`${url}/plans/plan_1`, send("PATCH", { coins: 10 })), planCtx()),
} as const;

describe("tarifas y cuota por plan: solo Super Admin", () => {
  for (const [name, call] of Object.entries(llamadas)) {
    it(`${name}: sin sesión → 401`, async () => {
      expect((await call()).status).toBe(401);
    });
    it(`${name}: sin ser Super Admin → 404`, async () => {
      session = { user: { id: "u2" } };
      selectQueue.push([{ isSuperAdmin: false, twoFactorEnabled: true, email: "b@x.test", name: "Bo" }]);
      expect((await call()).status).toBe(404);
    });
    it(`${name}: Super Admin sin segundo factor → 403`, async () => {
      session = { user: { id: "u3" } };
      selectQueue.push([{ isSuperAdmin: true, twoFactorEnabled: false, email: "c@x.test", name: "Cy" }]);
      expect((await call()).status).toBe(403);
    });
  }

  it("ninguna negada llegó al servicio", () => {
    for (const f of [ratesOverview, rateSet, planQuotasOverview, planQuotaUpdate]) expect(f).not.toHaveBeenCalled();
  });
});

describe("POST /rates", () => {
  const post = (body: unknown) => ratesRoute.POST(new Request(`${url}/rates`, send("POST", body)));

  it("cuerpo inválido → 422 y no llega al servicio", async () => {
    for (const body of [
      {},
      { key: "ai.inventada", coins: 1, note: "motivo" },
      { key: "ai.turn", coins: -1, note: "motivo" },
      { key: "ai.turn", coins: 1.234, note: "motivo" },
      { key: "ai.turn", coins: 1_000_000, note: "motivo" },
      { key: "ai.turn", coins: 1, note: "ab" },
      { key: "ai.turn", coins: 1, note: "motivo", effectiveFrom: "mañana" },
      { key: "ai.turn", coins: 1, note: "motivo", unitKind: "per_message" },
    ]) {
      asSuperAdmin();
      expect((await post(body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(rateSet).not.toHaveBeenCalled();
  });

  it("válido → 201 con la versión; pasa quién lo hizo y desde qué IP", async () => {
    rateSet.mockResolvedValue({ ok: true, rate: { id: "crt_1", key: "ai.turn", status: "current" } });
    asSuperAdmin();
    const res = await post({ key: "ai.turn", coins: 1.5, note: "calibración", effectiveFrom: "2030-01-01T00:00:00.000Z" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ rate: { id: "crt_1", key: "ai.turn", status: "current" } });
    expect(rateSet).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", email: "a@x.test" }),
      { key: "ai.turn", coins: 1.5, note: "calibración", effectiveFrom: "2030-01-01T00:00:00.000Z" }
    );
  });

  it("los errores del servicio salen con su código", async () => {
    for (const [status, code] of [[409, "credits_off"], [404, "unknown_rate"], [422, "invalid_date"], [409, "duplicate"]] as const) {
      rateSet.mockResolvedValueOnce({ ok: false, status, code, message: "m" });
      asSuperAdmin();
      const res = await post({ key: "ai.turn", coins: 1, note: "motivo" });
      expect([res.status, (await res.json()).error.code]).toEqual([status, code]);
    }
  });

  it("GET devuelve el historial", async () => {
    ratesOverview.mockResolvedValue([{ id: "crt_1" }]);
    asSuperAdmin();
    expect(await (await ratesRoute.GET(new Request(`${url}/rates`))).json()).toEqual({ rates: [{ id: "crt_1" }] });
  });
});

describe("PATCH /plans/:planId", () => {
  const patch = (body: unknown, id = "plan_9") => planRoute.PATCH(new Request(`${url}/plans/${id}`, send("PATCH", body)), planCtx(id));

  it("cuerpo inválido → 422", async () => {
    for (const body of [{}, { coins: -1 }, { coins: "10" }, { coins: 1.234 }, { coins: 1_000_001 }, { unlimited: false }, { unlimited: true, coins: 5 }, { coins: 5, extra: 1 }]) {
      asSuperAdmin();
      expect((await patch(body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(planQuotaUpdate).not.toHaveBeenCalled();
  });

  it("monedas o «sin tope» → 200, con el plan de la URL", async () => {
    planQuotaUpdate.mockResolvedValue({ ok: true, plan: { id: "plan_9" }, changed: true });
    asSuperAdmin();
    expect((await patch({ coins: 0 })).status).toBe(200); // 0 es válido: el plan no incluye monedas
    asSuperAdmin();
    expect(await (await patch({ unlimited: true, note: "enterprise" })).json()).toEqual({ plan: { id: "plan_9" }, changed: true });
    expect(planQuotaUpdate).toHaveBeenNthCalledWith(1, expect.objectContaining({ userId: "u1" }), "plan_9", { coins: 0 });
    expect(planQuotaUpdate).toHaveBeenNthCalledWith(2, expect.objectContaining({ userId: "u1" }), "plan_9", { unlimited: true, note: "enterprise" });
  });

  it("un plan que no existe → 404", async () => {
    planQuotaUpdate.mockResolvedValue({ ok: false, status: 404, code: "not_found", message: "Plan no encontrado" });
    asSuperAdmin();
    expect((await patch({ coins: 5 }, "nope")).status).toBe(404);
  });
});

describe("contratos y reglas puras", () => {
  it("solo se versionan las 6 tarifas del catálogo, cada una con su nombre", async () => {
    const lib = await import("@/lib/credits");
    expect(lib.EDITABLE_RATE_KEYS).toEqual(lib.DEFAULT_RATES.map((r) => r.key));
    expect(lib.EDITABLE_RATE_KEYS).toHaveLength(6);
    for (const k of lib.EDITABLE_RATE_KEYS) expect(lib.RATE_LABELS[k], k).toBeTruthy();
  });
});
