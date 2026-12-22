import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Spec 049 — las rutas del análisis de conversaciones: apagadas sin la bandera (404), solo dueño o administrador
 * (403), el aviso se CONFIRMA en cada corrida (422 sin `confirmar: true`), y los errores del motor salen con su código.
 */

const session = vi.hoisted(() => ({ role: "owner", organizationId: "org_a", userId: "usr_1" }));
vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  requireSession: async () => ({ ...session }),
  getSessionOrNull: async () => ({ ...session }),
}));
vi.mock("@/server/saas/enforcement", () => ({ subscriptionInactive: async () => null }));

const runner = vi.hoisted(() => {
  class AnalisisConflictError extends Error {}
  class AnalisisLimitError extends Error {
    constructor(readonly limite: number) {
      super("limite");
    }
  }
  class IaNoConfiguradaError extends Error {}
  return {
    AnalisisConflictError,
    AnalisisLimitError,
    IaNoConfiguradaError,
    iniciarAnalisis: vi.fn(),
    estimarAnalisis: vi.fn(),
    limpiarCorridas: vi.fn(),
  };
});
vi.mock("@/server/conversation-analysis/runner", () => runner);
const q = vi.hoisted(() => ({ listarCorridas: vi.fn(), obtenerCorrida: vi.fn(), borrarCorrida: vi.fn() }));
vi.mock("@/server/conversation-analysis/queries", () => q);
const props = vi.hoisted(() => ({ decidirPropuesta: vi.fn(), revertirPropuesta: vi.fn() }));
vi.mock("@/server/conversation-analysis/propuestas", () => props);

import { PARAMETROS_DEFECTO } from "@/lib/conversation-analysis/parametros";

const json = (method: string, body?: unknown) =>
  new Request("https://x/api/analisis-conversaciones", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  session.role = "owner";
  vi.stubEnv("ANALISIS_CONVERSACIONES", "on");
  runner.iniciarAnalisis.mockReset().mockResolvedValue("can_1");
  runner.estimarAnalisis.mockReset().mockResolvedValue({ seleccionadas: 10 });
  q.listarCorridas.mockReset().mockResolvedValue([]);
  q.obtenerCorrida.mockReset();
  q.borrarCorrida.mockReset();
  props.decidirPropuesta.mockReset();
  props.revertirPropuesta.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("bandera y permisos", () => {
  it("sin ANALISIS_CONVERSACIONES TODAS las rutas responden 404 y no tocan nada", async () => {
    vi.stubEnv("ANALISIS_CONVERSACIONES", "");
    const base = await import("@/app/api/analisis-conversaciones/route");
    const est = await import("@/app/api/analisis-conversaciones/estimacion/route");
    const one = await import("@/app/api/analisis-conversaciones/[id]/route");
    const prop = await import("@/app/api/analisis-conversaciones/propuestas/[id]/route");
    const res = [
      await base.GET(),
      await base.POST(json("POST", { confirmar: true })),
      await est.GET(json("GET")),
      await one.GET(json("GET"), ctx("x")),
      await one.DELETE(json("DELETE"), ctx("x")),
      await prop.POST(json("POST", { accion: "descartar" }), ctx("x")),
    ];
    expect(res.map((r) => r.status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect(runner.iniciarAnalisis).not.toHaveBeenCalled();
    expect(props.decidirPropuesta).not.toHaveBeenCalled();
  });

  it("quien atiende (sin permiso de configurar) recibe 403 en todas", async () => {
    session.role = "agent";
    const base = await import("@/app/api/analisis-conversaciones/route");
    const est = await import("@/app/api/analisis-conversaciones/estimacion/route");
    const one = await import("@/app/api/analisis-conversaciones/[id]/route");
    const prop = await import("@/app/api/analisis-conversaciones/propuestas/[id]/route");
    const res = [
      await base.GET(),
      await base.POST(json("POST", { confirmar: true })),
      await est.GET(json("GET")),
      await one.GET(json("GET"), ctx("x")),
      await one.DELETE(json("DELETE"), ctx("x")),
      await prop.POST(json("POST", { accion: "aplicar" }), ctx("x")),
    ];
    expect(res.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403]);
    expect(runner.iniciarAnalisis).not.toHaveBeenCalled();
  });
});

describe("POST /api/analisis-conversaciones", () => {
  it("exige confirmar el aviso en cada corrida", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/route");
    for (const body of [{}, { confirmar: false }, { confirmar: "true" }]) {
      const res = await POST(json("POST", body));
      expect(res.status).toBe(422);
      expect((await res.json()).error.code).toBe("confirmacion_requerida");
    }
    expect(runner.iniciarAnalisis).not.toHaveBeenCalled();
  });

  it("confirmado: 202 con el id y la organización de la SESIÓN", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/route");
    const res = await POST(json("POST", { confirmar: true, organizationId: "org_b" }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ id: "can_1" });
    // Sin `parametros`, los valores por defecto.
    expect(runner.iniciarAnalisis).toHaveBeenCalledWith("org_a", "usr_1", PARAMETROS_DEFECTO);
  });

  it("errores del motor con su código: sin IA 409, en curso 409, límite diario 429", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/route");
    runner.iniciarAnalisis.mockRejectedValueOnce(new runner.IaNoConfiguradaError());
    let res = await POST(json("POST", { confirmar: true }));
    expect([res.status, (await res.json()).error.code]).toEqual([409, "ia_no_configurada"]);
    runner.iniciarAnalisis.mockRejectedValueOnce(new runner.AnalisisConflictError());
    res = await POST(json("POST", { confirmar: true }));
    expect([res.status, (await res.json()).error.code]).toEqual([409, "en_curso"]);
    runner.iniciarAnalisis.mockRejectedValueOnce(new runner.AnalisisLimitError(3));
    res = await POST(json("POST", { confirmar: true }));
    expect([res.status, (await res.json()).error.code]).toEqual([429, "limite_diario"]);
  });
});

describe("GET/DELETE [id] y propuestas", () => {
  it("una corrida inexistente (o de otra organización) es 404; la respuesta no expone el sembrado ni las llaves", async () => {
    const one = await import("@/app/api/analisis-conversaciones/[id]/route");
    q.obtenerCorrida.mockResolvedValueOnce(null);
    expect((await one.GET(json("GET"), ctx("nope"))).status).toBe(404);
    q.borrarCorrida.mockResolvedValueOnce(false);
    expect((await one.DELETE(json("DELETE"), ctx("nope"))).status).toBe(404);
    expect(q.obtenerCorrida).toHaveBeenCalledWith("org_a", "nope");

    q.obtenerCorrida.mockResolvedValueOnce({
      run: { id: "can_1", organizationId: "org_a", params: { semilla: "s" }, startedBy: "usr_1", status: "done", report: { ok: 1 } },
      propuestas: [{ id: "cap_1", organizationId: "org_a", runId: "can_1", kind: "tono", title: "t", reason: "r", evidenceCount: 3, payload: { texto: "x" }, status: "proposed", decidedAt: null, decidedBy: null }],
    });
    const body = await (await one.GET(json("GET"), ctx("can_1"))).json();
    expect(body.run).toMatchObject({ id: "can_1", status: "done", report: { ok: 1 } });
    expect(body.run).not.toHaveProperty("params");
    expect(body.run).not.toHaveProperty("startedBy");
    expect(body.proposals[0]).toMatchObject({ id: "cap_1", kind: "tono", evidenceCount: 3 });
    expect(body.proposals[0]).not.toHaveProperty("organizationId");
  });

  it("decidir: cuerpo validado y cada error del motor con su código", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/propuestas/[id]/route");
    expect((await POST(json("POST", { accion: "borrar_todo" }), ctx("cap_1"))).status).toBe(422);
    expect(props.decidirPropuesta).not.toHaveBeenCalled();

    props.decidirPropuesta.mockResolvedValueOnce({ ok: true, estado: "applied" });
    expect((await POST(json("POST", { accion: "aplicar", texto: "Cercano" }), ctx("cap_1"))).status).toBe(200);
    expect(props.decidirPropuesta).toHaveBeenCalledWith("org_a", "usr_1", "cap_1", { accion: "aplicar", texto: "Cercano" });

    const casos: [string, number][] = [
      ["not_found", 404],
      ["ya_decidida", 409],
      ["no_aplicable", 422],
      ["kb_limit", 422],
      ["invalido", 422],
      ["sin_perfil", 404],
    ];
    for (const [error, status] of casos) {
      props.decidirPropuesta.mockResolvedValueOnce({ ok: false, error, detalle: "d" });
      expect((await POST(json("POST", { accion: "aplicar" }), ctx("cap_1"))).status).toBe(status);
    }
  });
});

describe("parámetros del análisis (Paso 2)", () => {
  const estUrl = (qs: string) => new Request(`https://x/api/analisis-conversaciones/estimacion${qs}`);

  it("POST con parámetros válidos: se pasan al motor completos (lo omitido toma el defecto)", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/route");
    const res = await POST(json("POST", { confirmar: true, parametros: { chats: 20, mensajesPorChat: 50, estratos: ["cita", "larga"] } }));
    expect(res.status).toBe(202);
    expect(runner.iniciarAnalisis).toHaveBeenCalledWith("org_a", "usr_1", {
      chats: 20,
      mensajesPorChat: 50,
      ventanaDias: 90,
      estratos: ["cita", "larga"],
    });
  });

  it("POST con parámetros fuera de opciones o de rango: 422 y no se lanza nada", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/route");
    const malos = [
      { chats: 60 },
      { chats: 12 },
      { mensajesPorChat: 200 },
      { mensajesPorChat: 0 },
      { ventanaDias: 10 },
      { ventanaDias: 400 },
      { estratos: [] },
      { estratos: ["x"] },
      { otra: 1 },
      "chats=20",
    ];
    for (const parametros of malos) {
      const res = await POST(json("POST", { confirmar: true, parametros }));
      expect(res.status, JSON.stringify(parametros)).toBe(422);
      expect((await res.json()).error.code).toBe("parametros_invalidos");
    }
    expect(runner.iniciarAnalisis).not.toHaveBeenCalled();
  });

  it("GET estimación: sin query usa los defectos; con query, los mismos parámetros validados", async () => {
    const { GET } = await import("@/app/api/analisis-conversaciones/estimacion/route");
    expect((await GET(estUrl(""))).status).toBe(200);
    expect(runner.estimarAnalisis).toHaveBeenLastCalledWith("org_a", expect.any(Date), PARAMETROS_DEFECTO);
    await GET(estUrl("?chats=15&mensajesPorChat=30&ventanaDias=30&estratos=traspaso,abandono"));
    expect(runner.estimarAnalisis).toHaveBeenLastCalledWith("org_a", expect.any(Date), {
      chats: 15,
      mensajesPorChat: 30,
      ventanaDias: 30,
      estratos: ["traspaso", "abandono"],
    });
  });

  it("GET estimación fuera de opciones o de rango: 422", async () => {
    const { GET } = await import("@/app/api/analisis-conversaciones/estimacion/route");
    runner.estimarAnalisis.mockClear();
    for (const qs of ["?chats=51", "?chats=7", "?chats=", "?mensajesPorChat=121", "?ventanaDias=29", "?ventanaDias=181", "?estratos=", "?estratos=x", "?otra=1"]) {
      const res = await GET(estUrl(qs));
      expect(res.status, qs).toBe(422);
      expect((await res.json()).error.code).toBe("parametros_invalidos");
    }
    expect(runner.estimarAnalisis).not.toHaveBeenCalled();
  });
});

describe("versiones y reversión (Paso 4)", () => {
  it("decidir acepta un texto de hasta 6000 caracteres (instrucciones) y no más", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/propuestas/[id]/route");
    props.decidirPropuesta.mockResolvedValueOnce({ ok: true, estado: "applied" });
    expect((await POST(json("POST", { accion: "aplicar", texto: "x".repeat(6000) }), ctx("cap_1"))).status).toBe(200);
    expect((await POST(json("POST", { accion: "aplicar", texto: "x".repeat(6001) }), ctx("cap_1"))).status).toBe(422);
  });

  it("revertir: solo dueño/administrador, apagada sin bandera y cada error con su código", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/propuestas/[id]/revertir/route");
    session.role = "agent";
    expect((await POST(json("POST"), ctx("cap_1"))).status).toBe(403);
    session.role = "owner";
    vi.stubEnv("ANALISIS_CONVERSACIONES", "");
    expect((await POST(json("POST"), ctx("cap_1"))).status).toBe(404);
    vi.stubEnv("ANALISIS_CONVERSACIONES", "on");
    expect(props.revertirPropuesta).not.toHaveBeenCalled();

    props.revertirPropuesta.mockResolvedValueOnce({ ok: true, estado: "reverted" });
    expect((await POST(json("POST"), ctx("cap_1"))).status).toBe(200);
    expect(props.revertirPropuesta).toHaveBeenCalledWith("org_a", "usr_1", "cap_1");
    for (const [error, status] of [["not_found", 404], ["cambio_posterior", 409], ["no_revertible", 409], ["sin_perfil", 404]] as const) {
      props.revertirPropuesta.mockResolvedValueOnce({ ok: false, error, detalle: "d" });
      expect((await POST(json("POST"), ctx("cap_1"))).status).toBe(status);
    }
  });
});
