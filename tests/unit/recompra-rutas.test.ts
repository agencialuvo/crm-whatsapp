import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";

/**
 * `/api/negocio/recompra/recordar` y `/ajustes`: solo dueño o administrador, con el módulo encendido y el plan que
 * incluye finanzas. Base y sesión simuladas; lo que se comprueba es el acceso y la traducción de cada resultado.
 */
const session = vi.hoisted(() => ({ role: "owner", organizationId: "org_1", userId: "usr_1" }));
vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  requireSession: async () => ({ ...session }),
  getSessionOrNull: async () => ({ ...session }),
}));
const gate = vi.hoisted(() => ({ plan: null as Response | null }));
vi.mock("@/server/business/saas-guard", () => ({ moduleGate: async () => gate.plan }));
vi.mock("@/server/automation/flag", () => ({ automationsEnabled: () => true }));
const svc = vi.hoisted(() => ({ remind: vi.fn(), get: vi.fn(), save: vi.fn(), flows: vi.fn() }));
vi.mock("@/server/business/repurchase-reminders", () => ({
  remindContact: svc.remind,
  getRepurchaseSettings: svc.get,
  saveRepurchaseSettings: svc.save,
  listReminderFlows: svc.flows,
}));

const prevSalon = process.env.SALON;
afterEach(() => {
  if (prevSalon === undefined) delete process.env.SALON;
  else process.env.SALON = prevSalon;
});
beforeEach(() => {
  process.env.SALON = "on";
  session.role = "owner";
  gate.plan = null;
  svc.remind.mockReset();
  svc.get.mockReset().mockResolvedValue({ autoEnabled: false, flowId: null, cooldownDays: 14, includeSoon: false, sendHour: 10, lastAutoRunOn: "2026-06-19" });
  svc.save.mockReset().mockImplementation(async (_o: string, s: unknown) => s);
  svc.flows.mockReset().mockResolvedValue([{ id: "fl_1", name: "Recordatorio" }]);
});

const json = (method: string, url: string, body?: unknown) =>
  new Request(`https://x${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

describe("POST /api/negocio/recompra/recordar", () => {
  let route: typeof import("@/app/api/negocio/recompra/recordar/route");
  beforeAll(async () => {
    route = await import("@/app/api/negocio/recompra/recordar/route");
  }, 60_000);
  const post = (body: unknown) => route.POST(json("POST", "/api/negocio/recompra/recordar", body));

  it.each(["owner", "admin"])("%s: por el motor → 201 y recuerda con su usuario", async (role) => {
    session.role = role;
    svc.remind.mockResolvedValue({ channel: "engine", flowId: "fl_1" });
    const res = await post({ contactId: "ct_1" });
    expect(res.status).toBe(201);
    expect(svc.remind).toHaveBeenCalledWith({ organizationId: "org_1", contactId: "ct_1", userId: "usr_1" });
  });

  it("por enlace de WhatsApp → 200 con la URL", async () => {
    svc.remind.mockResolvedValue({ channel: "wa_link", url: "https://wa.me/519" });
    const res = await post({ contactId: "ct_1" });
    expect(res.status).toBe(200);
    expect((await res.json()).url).toBe("https://wa.me/519");
  });

  it("no se pudo recordar (channel none) → 200 con el motivo en palabras", async () => {
    svc.remind.mockResolvedValue({ channel: "none", reason: "not_listed" });
    const res = await post({ contactId: "ct_1" });
    expect(res.status).toBe(200);
    expect((await res.json()).message).toMatch(/ya no está en la lista/);
    svc.remind.mockResolvedValue({ channel: "none", reason: "cooldown" });
    expect(typeof (await (await post({ contactId: "ct_1" })).json()).message).toBe("string");
  });

  it("un miembro del equipo → 403 sin tocar nada", async () => {
    session.role = "member";
    expect((await post({ contactId: "ct_1" })).status).toBe(403);
    expect(svc.remind).not.toHaveBeenCalled();
  });

  it("módulo apagado → 404; plan sin finanzas → su respuesta; sin tocar nada", async () => {
    delete process.env.SALON;
    expect((await post({ contactId: "ct_1" })).status).toBe(404);
    process.env.SALON = "on";
    gate.plan = new Response("plan", { status: 402 });
    expect((await post({ contactId: "ct_1" })).status).toBe(402);
    expect(svc.remind).not.toHaveBeenCalled();
  });

  it("cuerpo inválido o con campos de más → 422", async () => {
    expect((await post({})).status).toBe(422);
    expect((await post({ contactId: "ct_1", extra: 1 })).status).toBe(422);
    expect(svc.remind).not.toHaveBeenCalled();
  });
});

describe("/api/negocio/recompra/ajustes", () => {
  let route: typeof import("@/app/api/negocio/recompra/ajustes/route");
  beforeAll(async () => {
    route = await import("@/app/api/negocio/recompra/ajustes/route");
  }, 60_000);
  const valid = { autoEnabled: true, flowId: "fl_1", cooldownDays: 14, includeSoon: false, sendHour: 10 };

  it("GET devuelve los ajustes, el último día del automático y los flujos manuales", async () => {
    const res = await route.GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lastAutoRunOn).toBe("2026-06-19");
    expect(body.settings).not.toHaveProperty("lastAutoRunOn");
    expect(body.flows).toEqual([{ id: "fl_1", name: "Recordatorio" }]);
  });

  it("PUT guarda para la organización de la sesión", async () => {
    const res = await route.PUT(json("PUT", "/api/negocio/recompra/ajustes", valid));
    expect(res.status).toBe(200);
    expect(svc.save).toHaveBeenCalledWith("org_1", valid);
  });

  it("PUT con datos inválidos → 422 sin guardar", async () => {
    for (const bad of [{ ...valid, sendHour: 30 }, { ...valid, cooldownDays: 0 }, { autoEnabled: true }]) {
      expect((await route.PUT(json("PUT", "/api/negocio/recompra/ajustes", bad))).status).toBe(422);
    }
    expect(svc.save).not.toHaveBeenCalled();
  });

  it("un miembro del equipo → 403 en GET y PUT; sin tocar nada", async () => {
    session.role = "member";
    expect((await route.GET()).status).toBe(403);
    expect((await route.PUT(json("PUT", "/api/negocio/recompra/ajustes", valid))).status).toBe(403);
    expect(svc.get).not.toHaveBeenCalled();
    expect(svc.save).not.toHaveBeenCalled();
  });

  it("módulo apagado → 404 y plan bloqueado → su respuesta", async () => {
    delete process.env.SALON;
    expect((await route.GET()).status).toBe(404);
    process.env.SALON = "on";
    gate.plan = new Response("plan", { status: 402 });
    expect((await route.PUT(json("PUT", "/api/negocio/recompra/ajustes", valid))).status).toBe(402);
    expect(svc.save).not.toHaveBeenCalled();
  });
});
