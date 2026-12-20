import { afterEach, describe, expect, it, vi } from "vitest";

const signInEmail = vi.fn();

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "prueba" }) }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ BETTER_AUTH_SECRET: "secreto-de-prueba" }) }));
vi.mock("@/lib/auth", () => ({ getAuth: () => ({ api: { signInEmail } }) }));
vi.mock("@/server/auth/registration", () => ({ isPublicSignupAllowed: async () => true }));
vi.mock("@/server/auth/otp", () => ({ consumeOtp: async () => "ok" }));
vi.mock("@/server/auth/signup-verification", () => ({
  findPendingSignupWithPassword: async () => ({ id: "u1", name: "Ana", email: "ana@example.com" }),
  completeSignup: async () => {},
}));

import { POST } from "@/app/api/registro/verificar/route";
import { verifyCaptchaProof } from "@/server/auth/captcha";

const request = () =>
  new Request("http://localhost/api/registro/verificar", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "Ana@example.com", password: "contrasena1", code: "123456" }),
  });

afterEach(() => vi.unstubAllEnvs());

describe("verificar el registro abre la sesión", () => {
  it("con reCAPTCHA encendido presenta la constancia: el código del correo ya probó que es una persona", async () => {
    vi.stubEnv("RECAPTCHA_SECRET_KEY", "clave-secreta");
    vi.stubEnv("NEXT_PUBLIC_RECAPTCHA_SITE_KEY", "clave-publica");
    signInEmail.mockResolvedValue({ headers: new Headers({ "set-cookie": "sesion=1" }) });

    const res = await POST(request());

    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("sesion=1");
    const sent: Headers = signInEmail.mock.calls[0]![0].headers;
    // La misma comprobación que hace el candado de `/sign-in/email`.
    expect(verifyCaptchaProof(sent, "Ana@example.com")).toBe(true);
    expect(sent.get("user-agent")).toBe("prueba");
  });
});
