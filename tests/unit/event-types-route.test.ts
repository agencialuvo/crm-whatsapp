import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Enlaces de reserva — la API PÚBLICA sin base de datos: sin la bandera `AGENDA` no existe (404) y el señuelo
 * anti-bots responde «ok» sin tocar nada (si tocara la base, esta prueba fallaría: no hay ninguna).
 */
const params = { params: Promise.resolve({ orgSlug: "mi-negocio", eventSlug: "consulta" }) };
const call = async (method: "GET" | "POST", body?: unknown) => {
  const mod = await import("@/app/api/reservar/[orgSlug]/[eventSlug]/route");
  const req = new Request("http://localhost/api/reservar/mi-negocio/consulta", {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": `10.0.0.${Math.floor(Math.random() * 250)}` },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return method === "GET" ? mod.GET(req, params) : mod.POST(req, params);
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("API pública de reservas", () => {
  it("sin la bandera AGENDA responde 404 (GET y POST)", { timeout: 60_000 }, async () => {
    vi.stubEnv("AGENDA", "off");
    expect((await call("GET")).status).toBe(404);
    expect((await call("POST", { startUtc: "2026-10-19T14:00:00.000Z", visitor: { name: "Ana", phone: "51999888777" } })).status).toBe(404);
  });

  it("un cuerpo inválido da 422 y no llega a la base", async () => {
    vi.stubEnv("AGENDA", "on");
    const res = await call("POST", { startUtc: "mañana", visitor: { name: "A", phone: "1" } });
    expect(res.status).toBe(422);
  });

  it("el señuelo lleno responde ok sin crear nada", async () => {
    vi.stubEnv("AGENDA", "on");
    const res = await call("POST", {
      startUtc: "2026-10-19T14:00:00.000Z",
      visitor: { name: "Bot Spam", phone: "51999888777", website: "http://spam.example" },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
  });
});
