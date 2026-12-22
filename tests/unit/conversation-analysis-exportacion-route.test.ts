import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PARAMETROS_DEFECTO } from "@/lib/conversation-analysis/parametros";

/**
 * Spec 049, Paso 3 — la ruta que recibe chats exportados: apagada sin la bandera (404), solo dueño/admin (403),
 * parámetros con el mismo esquema del Paso 2 (422 `parametros_invalidos`), `confirmar` para analizar, topes de la
 * subida, y que lo subido solo viaja a la fuente en memoria (nunca a la respuesta ni a otro sitio).
 */

const session = vi.hoisted(() => ({ role: "owner", organizationId: "org_a", userId: "usr_1" }));
vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  requireSession: async () => ({ ...session }),
  getSessionOrNull: async () => ({ ...session }),
}));
vi.mock("@/server/saas/enforcement", () => ({ subscriptionInactive: async () => null }));
vi.mock("@/server/analytics/period", () => ({ businessTimezone: async () => "America/Lima" }));

const runner = vi.hoisted(() => {
  class AnalisisConflictError extends Error {}
  class AnalisisLimitError extends Error {}
  class IaNoConfiguradaError extends Error {}
  return { AnalisisConflictError, AnalisisLimitError, IaNoConfiguradaError, iniciarAnalisis: vi.fn(), estimarAnalisis: vi.fn() };
});
vi.mock("@/server/conversation-analysis/runner", () => runner);
const fuenteMock = vi.hoisted(() => ({ fuenteExportacion: vi.fn() }));
vi.mock("@/server/conversation-analysis/fuente-exportacion", () => fuenteMock);

const CHAT = [
  "31/12/2023, 21:41 - Ana López: Hola SECRETO-DEL-CHAT",
  "31/12/2023, 21:43 - Barbería Luvo: Hola Ana",
].join("\n");

function subida(campos: Record<string, string> = {}, archivos: { nombre: string; datos: string | Uint8Array }[] = [{ nombre: "Chat de WhatsApp con Ana López.txt", datos: CHAT }], headers: Record<string, string> = {}) {
  const f = new FormData();
  for (const a of archivos) f.append("archivos", new File([a.datos as BlobPart], a.nombre));
  for (const [k, v] of Object.entries(campos)) f.append(k, v);
  return new Request("https://x/api/analisis-conversaciones/exportacion", { method: "POST", body: f, headers });
}

beforeEach(() => {
  session.role = "owner";
  vi.stubEnv("ANALISIS_CONVERSACIONES", "on");
  runner.iniciarAnalisis.mockReset().mockResolvedValue("can_1");
  runner.estimarAnalisis.mockReset().mockResolvedValue({ seleccionadas: 3 });
  fuenteMock.fuenteExportacion.mockReset().mockResolvedValue({ tipo: "exportacion" });
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/analisis-conversaciones/exportacion", () => {
  it("sin la bandera 404 y sin permiso 403; no se lee nada", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/exportacion/route");
    vi.stubEnv("ANALISIS_CONVERSACIONES", "");
    expect((await POST(subida())).status).toBe(404);
    vi.stubEnv("ANALISIS_CONVERSACIONES", "on");
    session.role = "agent";
    expect((await POST(subida())).status).toBe(403);
    expect(fuenteMock.fuenteExportacion).not.toHaveBeenCalled();
  });

  it("estimar: usa los parámetros por defecto, pasa la fuente en memoria y NO devuelve texto del chat", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/exportacion/route");
    const res = await POST(subida({ modo: "estimar" }));
    expect(res.status).toBe(200);
    expect(runner.estimarAnalisis).toHaveBeenCalledWith("org_a", expect.any(Date), PARAMETROS_DEFECTO, { tipo: "exportacion" });
    expect(fuenteMock.fuenteExportacion).toHaveBeenCalledWith(
      "org_a",
      expect.objectContaining({ chats: expect.any(Array) }),
      { zonaHoraria: "America/Lima", excluir: [] }
    );
    const texto = await res.text();
    expect(texto).not.toContain("SECRETO-DEL-CHAT");
    expect(JSON.parse(texto).exportacion).toMatchObject({ archivosLeidos: 1, chatsLeidos: 1, rechazos: [] });
  });

  it("analizar exige confirmar en cada corrida y responde 202 con el id", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/exportacion/route");
    const sin = await POST(subida({ modo: "analizar" }));
    expect([sin.status, (await sin.json()).error.code]).toEqual([422, "confirmacion_requerida"]);
    expect(runner.iniciarAnalisis).not.toHaveBeenCalled();
    const ok = await POST(subida({ modo: "analizar", confirmar: "true", parametros: JSON.stringify({ chats: 10, mensajesPorChat: 30 }), excluir: JSON.stringify(["Pedro"]) }));
    expect(ok.status).toBe(202);
    expect(await ok.json()).toMatchObject({ id: "can_1" });
    expect(runner.iniciarAnalisis).toHaveBeenCalledWith("org_a", "usr_1", { ...PARAMETROS_DEFECTO, chats: 10, mensajesPorChat: 30 }, { tipo: "exportacion" });
    expect(fuenteMock.fuenteExportacion.mock.calls[0]![2]).toEqual({ zonaHoraria: "America/Lima", excluir: ["Pedro"] });
  });

  it("parámetros fuera de opciones o de rango: 422 `parametros_invalidos` y no se lee ni se lanza nada", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/exportacion/route");
    for (const parametros of [{ chats: 60 }, { mensajesPorChat: 7 }, { ventanaDias: 400 }, { estratos: [] }, { otra: 1 }, "no-json{"]) {
      const res = await POST(subida({ modo: "estimar", parametros: typeof parametros === "string" ? parametros : JSON.stringify(parametros) }));
      expect(res.status, JSON.stringify(parametros)).toBe(422);
      expect((await res.json()).error.code).toBe("parametros_invalidos");
    }
    expect(fuenteMock.fuenteExportacion).not.toHaveBeenCalled();
    expect(runner.estimarAnalisis).not.toHaveBeenCalled();
  });

  it("modo, `excluir` o cuerpo inválidos: 422", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/exportacion/route");
    expect((await POST(subida({ modo: "otro" }))).status).toBe(422);
    expect((await POST(subida({ excluir: "no-json" }))).status).toBe(422);
    expect((await POST(subida({ excluir: JSON.stringify([1, 2]) }))).status).toBe(422);
    const noForm = new Request("https://x/api/analisis-conversaciones/exportacion", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect((await POST(noForm)).status).toBe(422);
  });

  it("sin archivos 422; la subida que ya anuncia más del tope se corta con 413 sin leerla", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/exportacion/route");
    const vacio = await POST(subida({}, []));
    expect([vacio.status, (await vacio.json()).error.code]).toEqual([422, "sin_archivos"]);
    const grande = await POST(subida({}, undefined, { "content-length": String(80 * 1024 * 1024) }));
    expect([grande.status, (await grande.json()).error.code]).toEqual([413, "subida_demasiado_grande"]);
    const pesado = await POST(subida({}, [{ nombre: "x.zip", datos: new Uint8Array(26 * 1024 * 1024) }]));
    expect(pesado.status).toBe(413);
    expect(fuenteMock.fuenteExportacion).not.toHaveBeenCalled();
  });

  it("los archivos rechazados se reportan con su motivo y los buenos siguen", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/exportacion/route");
    const res = await POST(
      subida({ modo: "estimar" }, [
        { nombre: "Chat de WhatsApp con Ana López.txt", datos: CHAT },
        { nombre: "roto.txt", datos: "esto no es un chat" },
      ])
    );
    expect((await res.json()).exportacion).toMatchObject({ chatsLeidos: 1, rechazos: [{ archivo: "roto.txt", motivo: "no_es_exportacion" }] });
  });

  it("errores del motor con su código: sin IA 409, en curso 409, límite diario 429", async () => {
    const { POST } = await import("@/app/api/analisis-conversaciones/exportacion/route");
    const body = { modo: "analizar", confirmar: "true" };
    runner.iniciarAnalisis.mockRejectedValueOnce(new runner.IaNoConfiguradaError());
    expect((await POST(subida(body))).status).toBe(409);
    runner.iniciarAnalisis.mockRejectedValueOnce(new runner.AnalisisConflictError());
    expect((await POST(subida(body))).status).toBe(409);
    runner.iniciarAnalisis.mockRejectedValueOnce(new runner.AnalisisLimitError());
    expect((await POST(subida(body))).status).toBe(429);
  });
});
