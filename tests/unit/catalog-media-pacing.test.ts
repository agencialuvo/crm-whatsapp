import { describe, expect, it } from "vitest";
import {
  catalogMediaEntriesSchema,
  catalogMediaIdsSchema,
  entriesFromIds,
  isCatalogMediaKind,
  MAX_CATALOG_MEDIA,
  moveCatalogMedia,
  normalizeCatalogMedia,
} from "@/lib/salon/catalog-media";
import { agentPacingSchema, envFlagOn, resolveAgentPacing } from "@/lib/agent/pacing";

/**
 * 0106 — Reglas puras de la galería de servicios y ofertas (tope de 6, sin repetidos, orden 0..5) y del ritmo
 * del agente por negocio (con caída al entorno).
 */

const ids = (n: number) => Array.from({ length: n }, (_, i) => `med_${i + 1}`);

describe("galería: validación", () => {
  it("hasta 6 archivos; el 7.º se rechaza", () => {
    expect(MAX_CATALOG_MEDIA).toBe(6);
    expect(catalogMediaIdsSchema.safeParse(ids(6)).success).toBe(true);
    expect(catalogMediaIdsSchema.safeParse([]).success).toBe(true);
    const seven = catalogMediaIdsSchema.safeParse(ids(7));
    expect(seven.success).toBe(false);
    expect(seven.error?.issues[0]?.message).toContain("hasta 6");
  });

  it("un archivo no se repite en la galería", () => {
    const r = catalogMediaIdsSchema.safeParse(["med_1", "med_2", "med_1"]);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toContain("ya está");
  });

  it("con posiciones: 0..5, sin posición ni archivo repetidos", () => {
    expect(catalogMediaEntriesSchema.safeParse(entriesFromIds(ids(6))).success).toBe(true);
    expect(catalogMediaEntriesSchema.safeParse([{ mediaId: "med_1", sortOrder: 6 }]).success).toBe(false);
    expect(catalogMediaEntriesSchema.safeParse([{ mediaId: "med_1", sortOrder: -1 }]).success).toBe(false);
    expect(catalogMediaEntriesSchema.safeParse([{ mediaId: "med_1", sortOrder: 1.5 }]).success).toBe(false);
    expect(
      catalogMediaEntriesSchema.safeParse([
        { mediaId: "med_1", sortOrder: 0 },
        { mediaId: "med_2", sortOrder: 0 },
      ]).success
    ).toBe(false);
    expect(
      catalogMediaEntriesSchema.safeParse([
        { mediaId: "med_1", sortOrder: 0 },
        { mediaId: "med_1", sortOrder: 1 },
      ]).success
    ).toBe(false);
  });

  it("solo imágenes y videos", () => {
    expect(isCatalogMediaKind("image")).toBe(true);
    expect(isCatalogMediaKind("video")).toBe(true);
    expect(isCatalogMediaKind("document")).toBe(false);
  });
});

describe("galería: orden", () => {
  it("normaliza: ordena por posición, quita repetidos y cierra huecos", () => {
    expect(
      normalizeCatalogMedia([
        { mediaId: "c", sortOrder: 5 },
        { mediaId: "a", sortOrder: 0 },
        { mediaId: "b", sortOrder: 3 },
        { mediaId: "a", sortOrder: 4 },
        { mediaId: "d" },
      ])
    ).toEqual([
      { mediaId: "a", sortOrder: 0 },
      { mediaId: "b", sortOrder: 1 },
      { mediaId: "c", sortOrder: 2 },
      { mediaId: "d", sortOrder: 3 },
    ]);
  });

  it("mover un archivo renumera 0..n-1; un id ajeno no cambia nada", () => {
    const g = entriesFromIds(["a", "b", "c", "d"]);
    expect(moveCatalogMedia(g, "d", 0).map((e) => e.mediaId)).toEqual(["d", "a", "b", "c"]);
    expect(moveCatalogMedia(g, "a", 99).map((e) => e.mediaId)).toEqual(["b", "c", "d", "a"]);
    expect(moveCatalogMedia(g, "a", 99).map((e) => e.sortOrder)).toEqual([0, 1, 2, 3]);
    expect(moveCatalogMedia(g, "zz", 0)).toEqual(g);
  });
});

describe("ritmo del agente", () => {
  const env = { AGENT_COALESCE_MS: 6000, AGENT_PART_PAUSE_MS: 0, AGENT_TYPING_INDICATOR: undefined };

  it("sin perfil o sin valores: el entorno (el comportamiento de siempre)", () => {
    const base = { coalesceMs: 6000, partPauseMs: 0, typingIndicator: false };
    expect(resolveAgentPacing(null, env)).toEqual(base);
    expect(resolveAgentPacing(undefined, env)).toEqual(base);
    expect(resolveAgentPacing({ replyCoalesceMs: null, replyPartPauseMs: null, typingIndicator: null }, env)).toEqual(base);
    expect(resolveAgentPacing(null, { AGENT_COALESCE_MS: 3000 })).toEqual({ coalesceMs: 3000, partPauseMs: 0, typingIndicator: false });
  });

  it("lo que el negocio fijó manda, también el 0 y el «apagado»", () => {
    expect(resolveAgentPacing({ replyCoalesceMs: 0, replyPartPauseMs: 1500, typingIndicator: false }, { ...env, AGENT_TYPING_INDICATOR: "true" })).toEqual({
      coalesceMs: 0,
      partPauseMs: 1500,
      typingIndicator: false,
    });
    expect(resolveAgentPacing({ typingIndicator: true }, env).typingIndicator).toBe(true);
  });

  it("un valor guardado fuera de rango cae al entorno", () => {
    const r = resolveAgentPacing({ replyCoalesceMs: 99_999, replyPartPauseMs: -1 }, { ...env, AGENT_PART_PAUSE_MS: 800 });
    expect(r).toMatchObject({ coalesceMs: 6000, partPauseMs: 800 });
  });

  it("el indicador del entorno se enciende con true/1/on/yes/sí", () => {
    for (const v of ["true", "1", "on", "YES", "sí", " si "]) expect(envFlagOn(v)).toBe(true);
    for (const v of [undefined, "", "false", "0", "off", "no"]) expect(envFlagOn(v)).toBe(false);
  });

  it("validación de lo que se guarda: rangos 0..20000 y 0..5000, null = volver al entorno", () => {
    expect(agentPacingSchema.safeParse({ replyCoalesceMs: 20000, replyPartPauseMs: 5000, typingIndicator: true }).success).toBe(true);
    expect(agentPacingSchema.safeParse({ replyCoalesceMs: null, replyPartPauseMs: null, typingIndicator: null }).success).toBe(true);
    expect(agentPacingSchema.safeParse({}).success).toBe(true);
    expect(agentPacingSchema.safeParse({ replyCoalesceMs: 20001 }).success).toBe(false);
    expect(agentPacingSchema.safeParse({ replyPartPauseMs: 5001 }).success).toBe(false);
    expect(agentPacingSchema.safeParse({ replyPartPauseMs: -1 }).success).toBe(false);
    expect(agentPacingSchema.safeParse({ replyCoalesceMs: 10.5 }).success).toBe(false);
  });
});
