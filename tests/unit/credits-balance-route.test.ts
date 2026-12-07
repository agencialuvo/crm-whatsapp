import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Monedas — GET /api/credits/balance (sin base real): solo la organización de la sesión, sin sesión 401, con las
 * monedas apagadas `enabled: false`, y `canConfigure` según el rol (el enlace del indicador lo decide el servidor).
 */

let session: { organizationId: string; role: string; userId: string } | null = null;
const creditBadge = vi.fn();

vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  requireSession: async () => {
    if (!session) {
      const { UnauthorizedError } = await import("@/lib/auth/session");
      throw new UnauthorizedError();
    }
    return session;
  },
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true }), clientIp: () => "10.0.0.1" }));
vi.mock("@/server/saas/enforcement", () => ({ subscriptionInactive: async () => null }));
vi.mock("@/server/saas/credits-summary", () => ({ creditBadge }));

beforeEach(() => {
  session = null;
  creditBadge.mockReset();
});

const call = async () => (await import("@/app/api/credits/balance/route")).GET();

describe("GET /api/credits/balance", () => {
  it("sin sesión → 401 y no consulta nada", async () => {
    expect((await call()).status).toBe(401);
    expect(creditBadge).not.toHaveBeenCalled();
  });

  it("consulta SOLO la organización de la sesión", async () => {
    session = { organizationId: "org_A", role: "owner", userId: "u1" };
    creditBadge.mockResolvedValue({ enabled: true, metered: true, unlimited: false, total: 500, cutEnabled: false, turnCost: 0 });
    const res = await call();
    expect(res.status).toBe(200);
    expect(creditBadge).toHaveBeenCalledTimes(1);
    expect(creditBadge).toHaveBeenCalledWith("org_A");
    expect(await res.json()).toEqual({ enabled: true, metered: true, unlimited: false, total: 500, cutEnabled: false, turnCost: 0, canConfigure: true });
  });

  it("otra organización, otra consulta: nunca mezcla", async () => {
    creditBadge.mockImplementation(async (org: string) => ({ enabled: true, metered: true, unlimited: false, total: org === "org_A" ? 1 : 2, cutEnabled: false, turnCost: 0 }));
    session = { organizationId: "org_A", role: "owner", userId: "u1" };
    expect((await (await call()).json()).total).toBe(1);
    session = { organizationId: "org_B", role: "owner", userId: "u2" };
    expect((await (await call()).json()).total).toBe(2);
  });

  it("`canConfigure` sale del rol: dueño y administrador sí; el resto no", async () => {
    creditBadge.mockResolvedValue({ enabled: true, metered: true, unlimited: false, total: 1, cutEnabled: false, turnCost: 0 });
    const out: Record<string, boolean> = {};
    for (const role of ["owner", "admin", "agent", "member", "viewer"]) {
      session = { organizationId: "org_A", role, userId: "u" };
      out[role] = (await (await call()).json()).canConfigure;
    }
    expect(out.owner).toBe(true);
    expect(out.agent).toBe(false);
    expect(out.member).toBe(false);
  });

  it("monedas apagadas: `enabled: false` (y nada más que el rol)", async () => {
    session = { organizationId: "org_A", role: "agent", userId: "u1" };
    creditBadge.mockResolvedValue({ enabled: false });
    expect(await (await call()).json()).toEqual({ enabled: false, canConfigure: false });
  });
});
