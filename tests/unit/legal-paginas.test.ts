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
