import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { chatJson, extractJson } from "@/lib/ai";
import type { AiCredentialSecret } from "@/server/ai/credentials";

/**
 * #85 — La fila de Ajustes → IA de la organización, simulada. Sin fila
 * (`null`) el adaptador cae a las variables del entorno de abajo. Las marcas
 * de estado se capturan en vez de escribirse.
 */
const fila: { current: AiCredentialSecret | null } = { current: null };
const marcas: { status: number; nuevo: string }[] = [];

vi.mock("@/server/ai/credentials", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/ai/credentials")>();
  return {
    ...original,
    getAiCredentialSecret: async () => fila.current,
    getAiCredentialPublic: async () => fila.current,
    marcarEstadoPorRespuesta: async (_org: string, status: number) => {
      const nuevo = original.estadoSegunRespuesta(status);
      if (!nuevo) return false;
      marcas.push({ status, nuevo });
      return true;
    },
  };
});

const FILA_ORG: AiCredentialSecret = {
  provider: "openai_compatible",
  baseUrl: "https://proveedor.test/v1",
  model: "org/modelo",
  tokenLast4: "1234",
  status: "active",
  statusReason: null,
  statusChangedAt: null,
  updatedAt: new Date(),
  token: "tok-org-1234",
};

describe("extractJson (extracción robusta)", () => {
  it("JSON limpio", () => {
    expect(extractJson('{"action":"none"}')).toEqual({ action: "none" });
  });

  it("bloque ```json con texto alrededor", () => {
    const raw = 'Claro, aquí está:\n```json\n{"action":"reply","text":"hola"}\n```\nEspero que sirva.';
    expect(extractJson(raw)).toEqual({ action: "reply", text: "hola" });
  });

  it("JSON incrustado en prosa (primer { al último })", () => {
    const raw = 'La acción que tomaré es {"action":"handoff","reason":"cliente"} por lo dicho.';
    expect(extractJson(raw)).toEqual({ action: "handoff", reason: "cliente" });
  });

  it("sin JSON → null", () => {
    expect(extractJson("no tengo nada que decir")).toBeNull();
  });
});

describe("chatJson (reintentos y errores tipados)", () => {
  const schema = z.object({ action: z.literal("reply"), text: z.string() });

  beforeEach(() => {
    vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
    vi.stubEnv("DATABASE_URL", "postgresql://t:t@localhost:5432/t");
    vi.stubEnv("BETTER_AUTH_SECRET", "secret-de-test-suficiente");
    vi.stubEnv("ENCRYPTION_KEY", Buffer.alloc(32, 3).toString("base64"));
    vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN", "verify-test");
    vi.stubEnv("OPENROUTER_API_TOKEN", "token-test");
    vi.stubEnv("OPENROUTER_MODEL", "modelo-test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fila.current = null;
    marcas.length = 0;
  });

  function providerResponse(content: string) {
    return new Response(
      JSON.stringify({ choices: [{ message: { content } }] }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }

  it("salida inválida al primer intento → reintenta con STRICT y triunfa", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(providerResponse("no soy json"))
      .mockResolvedValueOnce(providerResponse('{"action":"reply","text":"ok"}'));
    vi.stubGlobal("fetch", fetchMock);

    const result = await chatJson(schema, [{ role: "user", content: "hola" }]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.text).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // el reintento agrega la instrucción STRICT
    const secondBody = JSON.parse(fetchMock.mock.calls[1]![1]!.body as string);
    expect(JSON.stringify(secondBody.messages)).toContain("STRICT");
  });

  it("proveedor caído (500 persistente) → error tipado, jamás excepción", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(new Response("boom", { status: 500 }))
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await chatJson(schema, [{ role: "user", content: "hola" }]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("provider_error");
    expect(fetchMock).toHaveBeenCalledTimes(3); // agotó los 3 intentos
  });

  describe("A1 — el fallo dice si es pasajero", () => {
    const falla = async (fetchMock: ReturnType<typeof vi.fn>) => {
      vi.stubGlobal("fetch", fetchMock);
      return chatJson(schema, [{ role: "user", content: "hola" }]);
    };

    it.each([
      [500, true],
      [503, true],
      [429, true],
      [408, true],
      [400, false],
      [403, false],
      [404, false],
      [422, false],
    ])("HTTP %s persistente → transient %s con su status", async (status, transient) => {
      const r = await falla(vi.fn().mockImplementation(() => Promise.resolve(new Response("x", { status }))));
      expect(r).toMatchObject({ ok: false, error: "provider_error", transient, status });
    });

    it("un error de red (TypeError) es pasajero y no trae status", async () => {
      const r = await falla(vi.fn().mockRejectedValue(new TypeError("fetch failed")));
      expect(r).toMatchObject({ ok: false, error: "provider_error", transient: true });
      expect((r as { status?: number }).status).toBeUndefined();
    });

    it("200 sin contenido es pasajero", async () => {
      const r = await falla(
        vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ choices: [] }), { status: 200 })))
      );
      expect(r).toMatchObject({ ok: false, error: "provider_error", transient: true });
    });

    it("401 con la llave del entorno: no es pasajero", async () => {
      const r = await falla(vi.fn().mockImplementation(() => Promise.resolve(new Response("no", { status: 401 }))));
      expect(r).toMatchObject({ ok: false, error: "provider_error", transient: false, status: 401 });
    });

    it("salida inválida: invalid_output y sin `transient`", async () => {
      const r = await falla(
        vi.fn().mockImplementation(() => Promise.resolve(providerResponse('{"action":"otra_cosa"}')))
      );
      expect(r).toMatchObject({ ok: false, error: "invalid_output" });
      expect((r as { transient?: boolean }).transient).toBeUndefined();
    });

    it("un 500 cuyo cuerpo menciona «JSON» sigue siendo del proveedor", async () => {
      const r = await falla(
        vi.fn().mockImplementation(() => Promise.resolve(new Response("invalid JSON upstream", { status: 502 })))
      );
      expect(r).toMatchObject({ ok: false, error: "provider_error", transient: true, status: 502 });
    });

    it("not_configured queda igual: sin transient", async () => {
      vi.stubEnv("OPENROUTER_API_TOKEN", "");
      vi.stubGlobal("fetch", vi.fn());
      const r = await chatJson(schema, [{ role: "user", content: "hola" }]);
      expect(r).toMatchObject({ ok: false, error: "not_configured" });
      expect((r as { transient?: boolean }).transient).toBeUndefined();
    });
  });

  describe("D5 — max_tokens", () => {
    const truncada = (content: string) =>
      new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "length" }] }), { status: 200 });

    it("envía max_tokens solo si se pide", async () => {
      const f = vi.fn().mockImplementation(() => Promise.resolve(providerResponse('{"action":"reply","text":"ok"}')));
      vi.stubGlobal("fetch", f);
      await chatJson(schema, [{ role: "user", content: "hola" }], { maxTokens: 800 });
      await chatJson(schema, [{ role: "user", content: "hola" }]);
      expect(JSON.parse(f.mock.calls[0]![1]!.body as string).max_tokens).toBe(800);
      expect(JSON.parse(f.mock.calls[1]![1]!.body as string)).not.toHaveProperty("max_tokens");
    });

    it("una respuesta cortada por el tope NO se usa, aunque sea JSON válido: reintenta pidiendo brevedad", async () => {
      const f = vi
        .fn()
        .mockResolvedValueOnce(truncada('{"action":"reply","text":"a medias"}'))
        .mockResolvedValueOnce(providerResponse('{"action":"reply","text":"corto"}'));
      vi.stubGlobal("fetch", f);
      const r = await chatJson(schema, [{ role: "user", content: "hola" }], { maxTokens: 50 });
      expect(r.ok && r.data.text).toBe("corto");
      expect(JSON.stringify(JSON.parse(f.mock.calls[1]![1]!.body as string).messages)).toContain("sé BREVE");
    });

    it("si siempre se corta: invalid_output, jamás una entrega a medias", async () => {
      vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(truncada('{"action":"reply","text":"x"}'))));
      const r = await chatJson(schema, [{ role: "user", content: "hola" }], { maxTokens: 50 });
      expect(r).toMatchObject({ ok: false, error: "invalid_output" });
    });
  });

  it("salida que nunca cumple el esquema → invalid_output", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(providerResponse('{"action":"otra_cosa"}'))
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await chatJson(schema, [{ role: "user", content: "hola" }]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("invalid_output");
  });

  it("sin token → not_configured sin tocar la red", async () => {
    vi.stubEnv("OPENROUTER_API_TOKEN", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await chatJson(schema, [{ role: "user", content: "hola" }]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("not_configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // ---- #85: la fila de Ajustes → IA ----------------------------------------

  it("la fila de la organización manda sobre el entorno: su base URL, su modelo y su llave", async () => {
    fila.current = FILA_ORG;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(providerResponse('{"action":"reply","text":"ok"}'));
    vi.stubGlobal("fetch", fetchMock);

    const result = await chatJson(schema, [{ role: "user", content: "hola" }], {
      organizationId: "org_1",
    });
    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://proveedor.test/v1/chat/completions");
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: "Bearer tok-org-1234",
    });
    expect(JSON.parse((init as RequestInit).body as string).model).toBe("org/modelo");
  });

  it("401 sobre la fila → pausa por llave y NO reintenta", async () => {
    fila.current = FILA_ORG;
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response("unauthorized", { status: 401 })));
    vi.stubGlobal("fetch", fetchMock);

    const result = await chatJson(schema, [{ role: "user", content: "hola" }], {
      organizationId: "org_1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("provider_error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(marcas).toEqual([{ status: 401, nuevo: "paused_invalid_token" }]);
  });

  it("402 sobre la fila → pausa por saldo", async () => {
    fila.current = FILA_ORG;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(new Response("", { status: 402 })))
    );
    await chatJson(schema, [{ role: "user", content: "hola" }], { organizationId: "org_1" });
    expect(marcas).toEqual([{ status: 402, nuevo: "paused_no_credit" }]);
  });

  it("429 sobre la fila → no pausa y agota los reintentos", async () => {
    fila.current = FILA_ORG;
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response("slow down", { status: 429 })));
    vi.stubGlobal("fetch", fetchMock);
    await chatJson(schema, [{ role: "user", content: "hola" }], { organizationId: "org_1" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(marcas).toEqual([]);
  });

  it("fila pausada → not_configured sin tocar la red, aunque el entorno tenga token", async () => {
    fila.current = { ...FILA_ORG, status: "paused_no_credit" };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await chatJson(schema, [{ role: "user", content: "hola" }], {
      organizationId: "org_1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("not_configured");
      expect(result.detail).toContain("saldo");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("401 con la llave del entorno (sin fila) → reintenta y no marca nada", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response("", { status: 401 })));
    vi.stubGlobal("fetch", fetchMock);
    await chatJson(schema, [{ role: "user", content: "hola" }], { organizationId: "org_1" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(marcas).toEqual([]);
  });
});
