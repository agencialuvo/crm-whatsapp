import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AUTH_RATE_LIMIT,
  checkRateLimit,
  clientIp,
  rateLimitKeys,
  resetRateLimit,
} from "@/lib/rate-limit";

describe("rate limit por IP (FR-062: 10 / 10 min → 429)", () => {
  beforeEach(() => resetRateLimit());

  it("permite hasta el máximo y bloquea el siguiente", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < AUTH_RATE_LIMIT.max; i++) {
      expect(
        checkRateLimit("login:1.2.3.4", AUTH_RATE_LIMIT, t0 + i).allowed
      ).toBe(true);
    }
    expect(
      checkRateLimit("login:1.2.3.4", AUTH_RATE_LIMIT, t0 + 100).allowed
    ).toBe(false);
  });

  it("la ventana desliza: pasados 10 minutos vuelve a permitir", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < AUTH_RATE_LIMIT.max; i++) {
      checkRateLimit("k", AUTH_RATE_LIMIT, t0 + i);
    }
    expect(checkRateLimit("k", AUTH_RATE_LIMIT, t0 + 1000).allowed).toBe(false);
    expect(
      checkRateLimit("k", AUTH_RATE_LIMIT, t0 + AUTH_RATE_LIMIT.windowMs + 500)
        .allowed
    ).toBe(true);
  });

  it("claves distintas (IPs) no se afectan entre sí", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < AUTH_RATE_LIMIT.max; i++) {
      checkRateLimit("login:1.1.1.1", AUTH_RATE_LIMIT, t0 + i);
    }
    expect(
      checkRateLimit("login:1.1.1.1", AUTH_RATE_LIMIT, t0 + 100).allowed
    ).toBe(false);
    expect(
      checkRateLimit("login:2.2.2.2", AUTH_RATE_LIMIT, t0 + 100).allowed
    ).toBe(true);
  });
});

describe("clientIp: a quién frenar (jamás a quién autorizar)", () => {
  const h = (init: Record<string, string>) => new Headers(init);

  it("el primer salto de x-forwarded-for es el cliente", () => {
    expect(clientIp(h({ "x-forwarded-for": " 203.0.113.9 , 10.0.0.2" }))).toBe("203.0.113.9");
  });

  it("sin x-forwarded-for, x-real-ip; sin ninguno, 'local'", () => {
    expect(clientIp(h({ "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
    expect(clientIp(h({}))).toBe("local");
    expect(clientIp(undefined)).toBe("local");
  });

  it("CF-Connecting-IP manda sobre x-forwarded-for (IPv4 e IPv6)", () => {
    const xff = { "x-forwarded-for": "1.2.3.4, 10.0.0.2", "x-real-ip": "198.51.100.7" };
    expect(clientIp(h({ ...xff, "cf-connecting-ip": " 203.0.113.9 " }))).toBe("203.0.113.9");
    expect(clientIp(h({ ...xff, "cf-connecting-ip": "2001:db8::1" }))).toBe("2001:db8::1");
  });

  it.each(["", "no-es-una-ip", "999.1.1.1", "203.0.113.9, 1.2.3.4", "203.0.113.9:443"])(
    "un CF-Connecting-IP inválido (%j) no cuenta: vale lo de siempre",
    (value) => {
      expect(clientIp(h({ "cf-connecting-ip": value, "x-forwarded-for": "198.51.100.1" }))).toBe("198.51.100.1");
      expect(clientIp(h({ "cf-connecting-ip": value }))).toBe("local");
    }
  );

  it("cambiar x-forwarded-for no estrena llave si viene CF-Connecting-IP", () => {
    const ips = ["1.1.1.1", "2.2.2.2"].map((fake) =>
      clientIp(h({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": fake }))
    );
    expect(new Set(ips)).toEqual(new Set(["203.0.113.9"]));
  });

  it("el limitador de Better Auth lee las mismas cabeceras y en el mismo orden", () => {
    expect(readFileSync("src/lib/auth/index.ts", "utf8")).toContain(
      'ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"]'
    );
  });

  it("el Caddy del repo (sin Cloudflare) no deja pasar el CF-Connecting-IP del cliente", () => {
    expect(readFileSync("Caddyfile", "utf8")).toMatch(/^\s*header_up -CF-Connecting-IP\s*$/m);
  });
});

describe("el mapa de llaves no crece para siempre", () => {
  beforeEach(() => resetRateLimit());

  it("con 10 000 llaves, las vencidas se barren y las vivas se quedan", () => {
    const opts = { windowMs: 60_000, max: 30 };
    const t0 = 1_000_000;
    for (let i = 0; i < 10_000; i++) checkRateLimit(`ip:${i}`, opts, t0);
    // Aún dentro de la ventana: nada se barre.
    checkRateLimit("ip:viva", opts, t0 + 10);
    expect(rateLimitKeys()).toBe(10_001);
    // Pasada la ventana: solo queda la llave nueva.
    checkRateLimit("ip:nueva", opts, t0 + 10 + opts.windowMs + 1);
    expect(rateLimitKeys()).toBe(1);
  });
});
