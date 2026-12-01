import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `DELETE /api/negocio/gastos/recurrentes/[id]` y `DELETE /api/negocio/gastos/[id]`: permisos (solo dueño/administrador), la
 * bandera SALON, el plan `finances`, los errores esperados y que la respuesta del segundo traiga la repetición. La base
 * está simulada; lo que toca Postgres está en `gastos-recurrentes-eliminar-live`.
 */
const session = vi.hoisted(() => ({ role: "owner", organizationId: "org_1", userId: "usr_1" }));
vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  requireSession: async () => ({ ...session }),
  getSessionOrNull: async () => ({ ...session }),
}));
const gate = vi.hoisted(() => ({ blocked: false }));
vi.mock("@/server/business/saas-guard", () => ({
  moduleGate: async () => (gate.blocked ? new Response(null, { status: 403 }) : null),
}));
const del = vi.hoisted(() => vi.fn());
vi.mock("@/server/business/expense-recurrence", () => ({ deleteRecurrence: del }));
const delExpense = vi.hoisted(() => vi.fn());
vi.mock("@/server/business/expenses", () => ({ deleteExpense: delExpense, updateExpense: vi.fn() }));

const prevSalon = process.env.SALON;
afterEach(() => {
  if (prevSalon === undefined) delete process.env.SALON;
  else process.env.SALON = prevSalon;
});

describe("DELETE de repeticiones y de gastos", () => {
  let DELETE_RULE: typeof import("@/app/api/negocio/gastos/recurrentes/[id]/route").DELETE;
  let DELETE_EXPENSE: typeof import("@/app/api/negocio/gastos/[id]/route").DELETE;
  beforeAll(async () => {
    ({ DELETE: DELETE_RULE } = await import("@/app/api/negocio/gastos/recurrentes/[id]/route"));
    ({ DELETE: DELETE_EXPENSE } = await import("@/app/api/negocio/gastos/[id]/route"));
  }, 60_000);
  beforeEach(() => {
    process.env.SALON = "on";
    session.role = "owner";
    gate.blocked = false;
    del.mockReset().mockResolvedValue({ deleted: true, name: "Alquiler", keptExpenses: 3 });
    delExpense.mockReset().mockResolvedValue({ recurrence: { id: "exr_1", name: "Alquiler", endMonth: null, canStop: true } });
  });
  const rule = (id = "exr_1") =>
    DELETE_RULE(new Request(`https://x/api/negocio/gastos/recurrentes/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });
  const expense = (id = "exi_1") =>
    DELETE_EXPENSE(new Request(`https://x/api/negocio/gastos/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });

  it("dueño: elimina la regla de SU organización y devuelve cuántos gastos se conservan", async () => {
    const res = await rule();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true, name: "Alquiler", keptExpenses: 3 });
    expect(del).toHaveBeenCalledWith("org_1", "exr_1");
  });

  it("un miembro → 403; sin SALON → 404; sin el plan de finanzas → bloqueado; nada se elimina", async () => {
    session.role = "member";
    expect((await rule()).status).toBe(403);
    session.role = "owner";
    delete process.env.SALON;
    expect((await rule()).status).toBe(404);
    process.env.SALON = "on";
    gate.blocked = true;
    expect((await rule()).status).toBe(403);
    expect(del).not.toHaveBeenCalled();
  });

  it("una repetición que no existe → 404 con su mensaje", async () => {
    const { SalonError } = await import("@/server/business/http");
    del.mockRejectedValue(new SalonError("not_found", 404, "La repetición no existe"));
    const res = await rule("exr_x");
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("not_found");
  });

  it("borrar un gasto devuelve la repetición a la que pertenecía, para ofrecer detenerla o eliminarla", async () => {
    const res = await expense();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recurrence: { id: "exr_1", name: "Alquiler", endMonth: null, canStop: true } });
    delExpense.mockResolvedValue({ recurrence: null });
    expect(await (await expense()).json()).toEqual({ ok: true, recurrence: null });
  });

  it("borrar un gasto: un miembro → 403 y no se borra", async () => {
    session.role = "member";
    expect((await expense()).status).toBe(403);
    expect(delExpense).not.toHaveBeenCalled();
  });
});
