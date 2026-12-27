import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { readJsonLimited } from "@/lib/read-json";
import { decryptSecret, encryptSecret } from "@/lib/crypto";

beforeAll(() => {
  process.env.APP_BASE_URL = "http://localhost:3000";
  process.env.DATABASE_URL = "postgres://x:x@127.0.0.1:1/x";
  process.env.BETTER_AUTH_SECRET = "s".repeat(32);
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.META_WEBHOOK_VERIFY_TOKEN = "v".repeat(16);
});

describe("cifrado: la etiqueta de autenticación va entera", () => {
  it("descifra lo que cifra", () => {
    expect(decryptSecret(encryptSecret("token-de-meta"))).toBe("token-de-meta");
  });

  it("rechaza una etiqueta recortada (GCM aceptaría 4 bytes si no se exige el largo)", () => {
    const value = encryptSecret("token-de-meta");
    const short = Buffer.from(value.tag, "base64").subarray(0, 4).toString("base64");
    expect(() => decryptSecret({ ...value, tag: short })).toThrow();
  });
});

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", { method: "POST", body, headers });

describe("cuerpo de las rutas públicas", () => {
  it("lee un JSON dentro del tope", async () => {
    expect(await readJsonLimited(post('{"a":"ñ"}'), 1024)).toEqual({ ok: true, data: { a: "ñ" } });
  });

  it("rechaza por tamaño aunque no venga content-length", async () => {
    const chunk = new TextEncoder().encode("x".repeat(600));
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(chunk);
        c.enqueue(chunk);
        c.close();
      },
    });
    const req = new Request("http://localhost/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(await readJsonLimited(req, 1000)).toEqual({ ok: false, reason: "too_large" });
  });

  it("rechaza un content-length declarado mayor que el tope", async () => {
    expect(await readJsonLimited(post("{}", { "content-length": "999999" }), 1000)).toEqual({ ok: false, reason: "too_large" });
  });

  it("distingue un JSON roto", async () => {
    expect(await readJsonLimited(post("{no"), 1000)).toEqual({ ok: false, reason: "invalid" });
  });

  it.each([
    "src/app/api/reservar/[orgSlug]/[eventSlug]/route.ts",
    "src/app/api/reservar/cita/[token]/route.ts",
    "src/app/api/registro/codigo/route.ts",
    "src/app/api/registro/verificar/route.ts",
    "src/app/api/login/two-factor/start/route.ts",
    "src/app/api/login/two-factor/verify/route.ts",
  ])("%s lee el cuerpo con tope", (file) => {
    const source = readFileSync(file, "utf8");
    expect(source).not.toContain("req.json()");
    expect(source).toMatch(/readJsonLimited\(req,|parseBody\(req, bodySchema, \{ maxBytes:/);
  });
});
