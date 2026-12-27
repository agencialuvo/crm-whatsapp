import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEGAL_FIELDS, isPlaceholder, legalValue, missingLegalKeys } from "@/lib/legal";

describe("datos legales (no se inventan)", () => {
  it("sin variable, devuelve un marcador visible", () => {
    const v = legalValue("LEGAL_RUC", {});
    expect(isPlaceholder(v)).toBe(true);
    expect(v).toContain("RUC");
  });
  it("con variable, usa el valor recortado", () => {
    expect(legalValue("LEGAL_CORREO", { LEGAL_CORREO: "  legal@ejemplo.test " })).toBe("legal@ejemplo.test");
  });
  it("una variable vacía cuenta como pendiente", () => {
    expect(missingLegalKeys({ LEGAL_RUC: "  " })).toHaveLength(LEGAL_FIELDS.length);
    expect(missingLegalKeys(Object.fromEntries(LEGAL_FIELDS.map((f) => [f.key, "x"])))).toEqual([]);
  });
});

describe("páginas públicas legales y render.yaml", () => {
  it.each(["privacidad", "terminos", "eliminacion-de-datos"])("%s no trae datos legales escritos a mano", (dir) => {
    const src = readFileSync(`src/app/${dir}/page.tsx`, "utf8");
    expect(src).toContain("legalValue(");
    expect(src).not.toMatch(/S\.A\.|S\.A\.C|E\.I\.R\.L|RUC:?\s*\d{8,}|@gmail\.com/);
  });
  it("render.yaml declara META_APP_SECRET sin valor (sync: false)", () => {
    const y = readFileSync("render.yaml", "utf8");
    expect(y).toMatch(/- key: META_APP_SECRET\s*\r?\n(?:\s*#.*\r?\n)*\s*sync: false/);
  });
});

import { legalRedirectUrl } from "@/lib/legal";

describe("redirección al dominio principal (LEGAL_BASE_URL)", () => {
  it("mapea cada ruta al nombre real del dominio principal", () => {
    const env = { LEGAL_BASE_URL: "https://sistemalia.com" };
    expect(legalRedirectUrl("/privacidad", env)).toBe("https://sistemalia.com/politica-de-privacidad");
    expect(legalRedirectUrl("/eliminacion-de-datos", env)).toBe("https://sistemalia.com/eliminacion-de-datos-de-usuario");
  });
  it("sin variable no redirige", () => expect(legalRedirectUrl("/privacidad", {})).toBeNull());
  it("redirige conservando la ruta y descartando rutas extra", () => {
    expect(legalRedirectUrl("/terminos", { LEGAL_BASE_URL: "https://sistemalia.com/algo?x=1" })).toBe("https://sistemalia.com/condiciones-del-servicio");
  });
  it("rechaza esquemas peligrosos y credenciales", () => {
    for (const v of ["javascript:alert(1)", "ftp://x.com", "https://u:p@x.com", "no es url"]) {
      expect(legalRedirectUrl("/privacidad", { LEGAL_BASE_URL: v })).toBeNull();
    }
  });
  it.each(["privacidad", "terminos", "eliminacion-de-datos"])("%s redirige si hay dominio", (dir) => {
    expect(readFileSync(`src/app/${dir}/page.tsx`, "utf8")).toContain("redirect(externa)");
  });
});
