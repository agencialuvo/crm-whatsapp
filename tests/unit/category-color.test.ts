import { describe, expect, it } from "vitest";
import {
  CATEGORY_COLOR_PRESETS,
  MIN_TEXT_CONTRAST,
  NEUTRAL_CATEGORY_COLOR,
  categoryKey,
  categoryTheme,
  contrastRatio,
  getAccessibleTextColor,
  normalizeHex,
  parseHex,
  resolveAppointmentTheme,
} from "@/lib/category-color";

describe("parseHex / normalizeHex", () => {
  it("acepta #RGB y #RRGGBB, con o sin #, en cualquier caja", () => {
    expect(parseHex("#fff")).toEqual({ r: 255, g: 255, b: 255 });
    expect(normalizeHex("1d4ed8")).toBe("#1D4ED8");
    expect(normalizeHex(" #abc ")).toBe("#AABBCC");
  });
  it("rechaza lo que no es un color sin lanzar", () => {
    for (const bad of ["", "#12", "#GGGGGG", "rojo", "#1234567", null, undefined, 5]) expect(normalizeHex(bad)).toBeNull();
  });
});

describe("getAccessibleTextColor", () => {
  it("blanco y amarillos/neones llevan texto oscuro; negro y azules oscuros, texto blanco", () => {
    expect(getAccessibleTextColor("#FFFFFF")).toBe("#111111");
    expect(getAccessibleTextColor("#FFFF00")).toBe("#111111");
    expect(getAccessibleTextColor("#39FF14")).toBe("#111111");
    expect(getAccessibleTextColor("#000000")).toBe("#FFFFFF");
    expect(getAccessibleTextColor("#111111")).toBe("#FFFFFF");
    expect(getAccessibleTextColor("#1D4ED8")).toBe("#FFFFFF");
  });
  it("un valor inválido se trata como el neutro", () => {
    expect(getAccessibleTextColor("nada")).toBe(getAccessibleTextColor(NEUTRAL_CATEGORY_COLOR));
  });
});

describe("categoryTheme", () => {
  const extremos = ["#FFFFFF", "#000000", "#111111", "#FFFF00", "#39FF14", "#FF00FF", "#00FFFF", ...CATEGORY_COLOR_PRESETS];
  it.each(extremos)("%s: el texto sobre el fondo suave cumple 4.5:1 y el texto sobre sólido es legible", (hex) => {
    const t = categoryTheme(hex);
    expect(contrastRatio(t.textOnSoft, t.bgSoft)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(t.textOnSolid, t.colorHex)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST - 0.01);
    // La barra lateral se ve sobre el blanco.
    expect(contrastRatio(t.borderAccent, "#FFFFFF")).toBeGreaterThanOrEqual(3);
  });
  it("el fondo suave es un tinte claro del color", () => {
    expect(categoryTheme("#1D4ED8").bgSoft).toMatch(/^#[0-9A-F]{6}$/);
    expect(contrastRatio(categoryTheme("#1D4ED8").bgSoft, "#FFFFFF")).toBeLessThan(1.3);
  });
  it("sin color o con uno inválido cae al neutro", () => {
    expect(categoryTheme(null).colorHex).toBe(NEUTRAL_CATEGORY_COLOR);
    expect(categoryTheme("zzz").colorHex).toBe(NEUTRAL_CATEGORY_COLOR);
  });
  it("`auto` pinta sólido los oscuros y suave los claros", () => {
    expect(categoryTheme("#111111", "auto").resolvedMode).toBe("solid");
    expect(categoryTheme("#FFFF00", "auto").resolvedMode).toBe("soft");
    expect(categoryTheme("#FFFF00", "solid").resolvedMode).toBe("solid");
  });
});

describe("resolveAppointmentTheme", () => {
  it("por categoría usa el color de su categoría; sin categoría, neutro", () => {
    expect(resolveAppointmentTheme({ categoryColor: { hex: "#047857", mode: "soft" } }).colorHex).toBe("#047857");
    expect(resolveAppointmentTheme({ categoryColor: null }).colorHex).toBe(NEUTRAL_CATEGORY_COLOR);
  });
  it("por especialista (reservado) usa el color del profesional", () => {
    expect(resolveAppointmentTheme({ staffColor: "#BE185D", categoryColor: { hex: "#047857", mode: "soft" } }, { mode: "specialist" }).colorHex).toBe("#BE185D");
  });
});

describe("categoryKey", () => {
  it("une «Corte», «corte » y «CORTE»", () => {
    expect(categoryKey("  Corte  ")).toBe("corte");
    expect(categoryKey("Corte   de  pelo")).toBe("corte de pelo");
  });
});
