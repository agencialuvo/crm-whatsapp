import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Auditoría de seguridad — regresiones de lo corregido:
 *  1. El token del webhook (segmento secreto de la URL + token de verificación) solo lo ve quien configura.
 *  2. `/api/bot/*` opera sobre una organización DETERMINISTA (la más antigua), no la que devuelva Postgres.
 *  3. El «una vez por año» del cumpleaños toma un candado por cliente y año antes de comprobarlo.
 */

const session = vi.hoisted(() => ({ role: "owner" as string, organizationId: "org_a", userId: "usr_1" }));
vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  requireSession: async () => ({ ...session }),
  getSessionOrNull: async () => ({ ...session }),
}));
vi.mock("@/lib/env", () => ({
  getEnv: () => ({ APP_BASE_URL: "https://crm.ejemplo.test", META_WEBHOOK_VERIFY_TOKEN: "verify-secreto-123" }),
}));
vi.mock("@/server/saas/enforcement", () => ({ subscriptionInactive: async () => false }));

describe("GET /api/settings/webhook — el token es secreto de la instancia", () => {
  let route: typeof import("@/app/api/settings/webhook/route");
  beforeAll(async () => {
    route = await import("@/app/api/settings/webhook/route");
  }, 60_000);
  beforeEach(() => {
    session.role = "owner";
  });

  it("un miembro del equipo recibe 403 y la respuesta no lleva el token", async () => {
    session.role = "member";
    const res = await route.GET();
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("verify-secreto-123");
  });

  it("dueño y administrador lo siguen viendo (configurar el webhook en Meta)", async () => {
    for (const role of ["owner", "admin"]) {
      session.role = role;
      const res = await route.GET();
      expect(res.status, role).toBe(200);
      const body = (await res.json()) as { verifyToken: string; url: string };
      expect(body.verifyToken).toBe("verify-secreto-123");
      expect(body.url).toContain("verify-secreto-123");
    }
  });
});

describe("/api/bot/* — organización de la instancia determinista", () => {
  it("se elige por fecha de alta (la más antigua) y no al azar", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/server/bot/auth.ts", "utf8");
    const fn = src.slice(src.indexOf("export async function resolveInstanceOrg"));
    expect(fn).toMatch(/\.orderBy\(asc\(schema\.organization\.createdAt\)/);
    expect(fn.indexOf(".orderBy(")).toBeLessThan(fn.indexOf(".limit(1)"));
  });
});

describe("Descuento de cumpleaños — sin carrera entre cobros simultáneos", () => {
  it("el candado por organización + cliente + año va ANTES de comprobar si ya lo usó", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/server/business/sales-service.ts", "utf8");
    const lock = src.indexOf("pg_advisory_xact_lock(hashtext(${`birthday:${organizationId}:${c.id}:${year}`}))");
    const check = src.indexOf("await birthdayUsedInYear(tx, organizationId, c.id, year)");
    expect(lock).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(lock);
  });
});
