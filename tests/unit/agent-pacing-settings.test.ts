import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Ritmo del agente en Ajustes → Agente: los conversores de segundos de la pantalla y la ruta `/api/agent/profile`
 * (GET con el ritmo y sus valores por defecto; PUT parcial, `null` = por defecto, 422 fuera de rango, 403 sin
 * permiso y la caché de `loadAgentPacing` limpia solo cuando cambia el ritmo). Base y sesión simuladas; lo que toca
 * Postgres de verdad está en `agent-pacing-settings-live`.
 */

const h = vi.hoisted(() => ({
  role: "owner" as string,
  selects: [] as unknown[][],
  updates: [] as Record<string, unknown>[],
  updateResult: [{ id: "ap_1" }] as unknown[],
  clear: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  requireSession: async () => ({ role: h.role, organizationId: "org_a", userId: "usr_1" }),
  getSessionOrNull: async () => ({ role: h.role, organizationId: "org_a", userId: "usr_1" }),
}));
vi.mock("@/server/saas/enforcement", () => ({ subscriptionInactive: async () => null }));
vi.mock("@/lib/ai/provider", () => ({
  estadoIaDe: async () => ({ activa: true }),
  mensajeDeEstado: () => null,
}));
vi.mock("@/server/ai/pacing", () => ({
  clearAgentPacingCache: h.clear,
  pacingEnv: () => ({ AGENT_COALESCE_MS: 6000, AGENT_PART_PAUSE_MS: 0, AGENT_TYPING_INDICATOR: undefined }),
}));
vi.mock("@/lib/db/tenant", () => ({ scoped: () => ({}) }));
vi.mock("@/lib/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/db")>();
  const chain = (result: () => unknown, onSet?: (v: Record<string, unknown>) => void) => {
    const proxy: Record<string, unknown> = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "then") {
          return (ok: (v: unknown) => unknown, err: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, err);
        }
        return (...args: unknown[]) => {
          if (prop === "set") onSet?.(args[0] as Record<string, unknown>);
          return proxy;
        };
      },
    });
    return proxy;
  };
  const db = {
    select: () => chain(() => h.selects.shift() ?? []),
    update: () => chain(() => h.updateResult, (v) => h.updates.push(v)),
  };
  return { ...original, getDb: () => db };
});

import { msToSeconds, secondsToMs } from "@/lib/agent/pacing";
import { GET, PUT } from "@/app/api/agent/profile/route";

const PROFILE = {
  id: "ap_1",
  organizationId: "org_a",
  enabled: true,
  name: "Asistente",
  tone: null,
  instructions: null,
  escalationRules: null,
  greeting: null,
  replyCoalesceMs: 2500,
  replyPartPauseMs: null,
  typingIndicator: true,
};

const put = (body: unknown) =>
  PUT(new Request("https://x/api/agent/profile", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

beforeEach(() => {
  h.role = "owner";
  h.selects = [];
  h.updates = [];
  h.updateResult = [{ id: "ap_1" }];
  h.clear.mockClear();
});

describe("segundos ⇄ milisegundos (pasos de medio segundo)", () => {
  it("ms → s redondeado al medio segundo", () => {
    expect(msToSeconds(6000)).toBe(6);
    expect(msToSeconds(1500)).toBe(1.5);
    expect(msToSeconds(1250)).toBe(1.5);
    expect(msToSeconds(1200)).toBe(1);
    expect(msToSeconds(0)).toBe(0);
  });

  it("s → ms redondeado al medio segundo, nunca negativo; lo que no es número da NaN", () => {
    expect(secondsToMs(6)).toBe(6000);
    expect(secondsToMs(1.3)).toBe(1500);
    expect(secondsToMs(0.2)).toBe(0);
    expect(secondsToMs(20)).toBe(20000);
    expect(secondsToMs(-3)).toBe(0);
    expect(secondsToMs(Number.NaN)).toBeNaN();
  });
});

describe("GET /api/agent/profile", () => {
  it("incluye lo guardado (null = por defecto) y los valores por defecto del entorno, sin cambiar lo demás", async () => {
    h.selects = [[PROFILE], [PROFILE]];
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile).toEqual({
      enabled: true,
      name: "Asistente",
      tone: null,
      instructions: null,
      escalationRules: null,
      greeting: null,
    });
    expect(body.pacing).toEqual({ replyCoalesceMs: 2500, replyPartPauseMs: null, typingIndicator: true });
    expect(body.pacingDefaults).toEqual({ coalesceMs: 6000, partPauseMs: 0, typingIndicator: false });
    expect(body.aiConfigured).toBe(true);
  });

  it("sin perfil: 404 como antes", async () => {
    h.selects = [[]];
    expect((await GET()).status).toBe(404);
  });
});

describe("PUT /api/agent/profile — ritmo", () => {
  it("parcial: solo lo que viene; cambiar el ritmo limpia la caché de ESE negocio", async () => {
    const res = await put({ replyCoalesceMs: 3000 });
    expect(res.status).toBe(200);
    expect(h.updates).toHaveLength(1);
    const { updatedAt, ...set } = h.updates[0]!;
    expect(updatedAt).toBeInstanceOf(Date);
    expect(set).toEqual({ replyCoalesceMs: 3000 });
    expect(h.clear).toHaveBeenCalledWith("org_a");
  });

  it("null vuelve al valor por defecto (y también limpia la caché)", async () => {
    expect((await put({ replyCoalesceMs: null, replyPartPauseMs: null, typingIndicator: null })).status).toBe(200);
    expect(h.updates[0]).toMatchObject({ replyCoalesceMs: null, replyPartPauseMs: null, typingIndicator: null });
    expect(h.clear).toHaveBeenCalledTimes(1);
  });

  it("0 es un valor explícito válido (responder sin esperar)", async () => {
    expect((await put({ replyCoalesceMs: 0, replyPartPauseMs: 0, typingIndicator: false })).status).toBe(200);
    expect(h.updates[0]).toMatchObject({ replyCoalesceMs: 0, replyPartPauseMs: 0, typingIndicator: false });
  });

  it("fuera de rango o con decimales → 422 y no guarda nada", async () => {
    for (const body of [
      { replyCoalesceMs: 20001 },
      { replyCoalesceMs: -1 },
      { replyPartPauseMs: 5001 },
      { replyPartPauseMs: 1.5 },
      { typingIndicator: "sí" },
    ]) {
      const res = await put(body);
      expect(res.status).toBe(422);
    }
    expect(h.updates).toHaveLength(0);
    expect(h.clear).not.toHaveBeenCalled();
  });

  it("cambiar solo el comportamiento NO limpia la caché del ritmo", async () => {
    expect((await put({ name: "Nea", tone: "cercano" })).status).toBe(200);
    expect(h.updates[0]).toMatchObject({ name: "Nea", tone: "cercano" });
    expect(h.updates[0]).not.toHaveProperty("replyCoalesceMs");
    expect(h.clear).not.toHaveBeenCalled();
  });

  it("sin permiso de configurar: 403 y no guarda", async () => {
    h.role = "agent";
    expect((await put({ replyCoalesceMs: 3000 })).status).toBe(403);
    expect(h.updates).toHaveLength(0);
  });

  it("sin perfil: 404 y no limpia la caché", async () => {
    h.updateResult = [];
    expect((await put({ replyCoalesceMs: 3000 })).status).toBe(404);
    expect(h.clear).not.toHaveBeenCalled();
  });
});
