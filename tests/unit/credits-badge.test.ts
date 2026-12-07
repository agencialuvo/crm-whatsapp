import { describe, expect, it } from "vitest";
import { formatCoinsLabel } from "@/lib/credits";
import { ASK_RECHARGE_HINT, BADGE_HREF, BADGE_WARN_TURNS, badgeView, MANUAL_RECHARGE, parseContactUrl, type CreditBadgeDto } from "@/lib/credits-badge";

/** Monedas — el indicador de la cabecera y la recarga manual: reglas puras (sin base, sin entorno, sin DOM). */

const on = (over: Partial<Extract<CreditBadgeDto, { enabled: true }>> = {}): CreditBadgeDto => ({
  enabled: true, metered: true, unlimited: false, total: 12_345, cutEnabled: false, turnCost: 0, ...over,
});
const admin = { canConfigure: true };
const member = { canConfigure: false };

describe("badgeView: cuándo se pinta y qué dice", () => {
  it("monedas apagadas (o sin respuesta): no se renderiza", () => {
    expect(badgeView({ enabled: false }, admin)).toBeNull();
    expect(badgeView(null, admin)).toBeNull();
    expect(badgeView(undefined, member)).toBeNull();
  });

  it("sin cuenta: «—», neutro, y explica por qué", () => {
    const v = badgeView(on({ metered: false, total: 0 }), admin)!;
    expect(v).toMatchObject({ label: "—", tone: "neutral" });
    expect(v.tooltip).toContain("aún no tiene monedas asignadas");
  });

  it("sin tope: «∞» y neutro, aunque el corte esté activo", () => {
    expect(badgeView(on({ unlimited: true, cutEnabled: true, total: 0 }), admin)).toMatchObject({ label: "∞", tone: "neutral" });
  });

  it("saldo normal: cantidad REDONDEADA en el texto y EXACTA (2 decimales) en el tooltip", () => {
    const v = badgeView(on({ total: 12_345 }), admin)!; // 123,45 monedas
    expect(v.label).toBe("123");
    expect(v.tooltip).toContain(formatCoinsLabel(12_345)); // 123,45 monedas con el formato de es-PE
    expect(formatCoinsLabel(12_345)).toMatch(/^123\D45 monedas$/);
    expect(badgeView(on({ total: 12_350 }), admin)!.label).toBe("124"); // 123,5 → 124
    expect(badgeView(on({ total: 100 }), admin)!.tooltip).toContain("1 moneda");
    expect(badgeView(on({ total: 1_234_500 }), admin)!.label).toMatch(/^12\D?345$/); // separador de miles de es-PE
  });

  it("MODO SOMBRA: siempre neutro, aunque el saldo sea 0 o negativo, y lo dice", () => {
    for (const total of [50_000, 100, 0, -500]) {
      const v = badgeView(on({ total, cutEnabled: false, turnCost: 100 }), admin)!;
      expect(v.tone, String(total)).toBe("neutral");
      expect(v.tooltip).toContain("no detienen nada");
    }
  });

  it("con el corte activo: rojo en 0 (o menos), ámbar por debajo de 10 turnos, neutro desde ahí", () => {
    const cut = (total: number) => badgeView(on({ cutEnabled: true, turnCost: 100, total }), admin)!;
    expect(cut(0).tone).toBe("danger");
    expect(cut(-300).tone).toBe("danger");
    expect(cut(1).tone).toBe("warning");
    expect(cut(100 * BADGE_WARN_TURNS - 1).tone).toBe("warning");
    expect(cut(100 * BADGE_WARN_TURNS).tone).toBe("neutral"); // justo 10 turnos: ya no es poco
    expect(cut(50_000).tone).toBe("neutral");
    expect(cut(0).tooltip).toContain("en pausa");
  });

  it("con el corte activo y sin costo de turno conocido no hay ámbar (solo rojo en 0)", () => {
    expect(badgeView(on({ cutEnabled: true, turnCost: 0, total: 5 }), admin)!.tone).toBe("neutral");
  });

  it("el enlace solo existe para quien configura; los demás lo ven sin enlace y con la indicación", () => {
    expect(badgeView(on(), admin)!.href).toBe(BADGE_HREF);
    expect(BADGE_HREF).toBe("/ajustes/monedas");
    const m = badgeView(on(), member)!;
    expect(m.href).toBeNull();
    expect(m.tooltip).toContain("Consulta a quien administra tu cuenta");
    expect(badgeView(on(), admin)!.tooltip).not.toContain("Consulta a quien administra");
    for (const d of [on({ metered: false }), on({ unlimited: true })]) expect(badgeView(d, member)!.href).toBeNull();
  });
});

describe("parseContactUrl: la forma de pedir una recarga a mano", () => {
  it("acepta https/http y mailto, y distingue WhatsApp", () => {
    expect(parseContactUrl("https://wa.me/51999888777?text=Quiero%20recargar")).toMatchObject({ kind: "whatsapp", label: "Escribir por WhatsApp" });
    expect(parseContactUrl("https://api.whatsapp.com/send?phone=51999")).toMatchObject({ kind: "whatsapp" });
    expect(parseContactUrl("https://miempresa.pe/recargas")).toMatchObject({ kind: "web", label: "Pedir una recarga" });
    expect(parseContactUrl("http://miempresa.pe")).toMatchObject({ kind: "web" });
    expect(parseContactUrl("mailto:ventas@miempresa.pe")).toMatchObject({ kind: "mail", href: "mailto:ventas@miempresa.pe" });
    expect(parseContactUrl("  https://wa.me/51999  ")?.href).toBe("https://wa.me/51999");
  });

  it("descarta todo lo demás: vacío, texto suelto, esquemas peligrosos, credenciales y valores enormes", () => {
    for (const bad of [undefined, null, "", "   ", "hola", "wa.me/51999", "javascript:alert(1)", "data:text/html,<b>", "ftp://x.pe", "file:///etc/passwd", "https://user:pw@x.pe", "mailto:", "mailto:sin-arroba", "mailto:a@b c", `https://x.pe/${"a".repeat(400)}`]) {
      expect(parseContactUrl(bad as string | null | undefined), String(bad)).toBeNull();
    }
  });
});

describe("textos de la recarga manual", () => {
  it("no mandan a un botón que no existe y no prometen Culqi", () => {
    expect(MANUAL_RECHARGE.text).toContain("se asignan a mano");
    expect(MANUAL_RECHARGE.noContact).toContain("quien administra");
    expect(ASK_RECHARGE_HINT).toContain("Pide una recarga");
    for (const t of [MANUAL_RECHARGE.text, MANUAL_RECHARGE.noContact, ASK_RECHARGE_HINT]) expect(t).not.toMatch(/culqi|tarjeta|comprar/i);
  });
});
