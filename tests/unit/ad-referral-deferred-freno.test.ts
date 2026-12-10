import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * El envío diferido por anuncio (conjunto/campaña) NO sale si una PERSONA ya contestó tras el mensaje del anuncio, y
 * sí sale cuando no hubo respuesta o solo contestó la IA o una automatización (esas dos las decide la consulta SQL de
 * `personaRespondioDespues`; su comportamiento real contra Postgres está en `ad-referral-tardio-live.test.ts`).
 * Aquí, con dobles: la cadena de decisión del emisor.
 */

const filas = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
const emitir = vi.hoisted(() => vi.fn(async (_input: Record<string, unknown>) => 1));

vi.mock("@/lib/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/db")>();
  const cadena: Record<string, unknown> = {};
  for (const m of ["from", "innerJoin", "where", "limit"]) cadena[m] = () => cadena;
  cadena.then = (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(filas.rows).then(ok, ko);
  return { ...real, getDb: () => ({ select: () => cadena }) };
});
vi.mock("@/server/automation/events", () => ({ emitAutomationEvent: emitir }));
vi.mock("@/server/automation/ad-referral", () => ({
  adWindowGate: () => async () => null,
  loadAdContext: async () => ({}),
  loadAdHierarchy: async () => ({ adId: "ad_1", adsetId: "as_1", campaignId: "cp_1" }),
}));

import { emitDeferredAdReferrals } from "@/server/automation/ad-referral-deferred";
import type { TriggerStore } from "@/server/automation/trigger-store";

const NOW = new Date("2026-06-10T12:00:00Z");
const store = {
  activeFlows: vi.fn(async () => [{ id: "aut_1", name: "F", triggerConfig: { campaignId: "cp_1" } }]),
} as unknown as TriggerStore;

const fila = (over: Record<string, unknown> = {}) => ({
  contactId: "ct_1",
  conversationId: "cv_1",
  attributedAt: new Date("2026-06-10T10:00:00Z"),
  sourceId: "ad_1",
  headline: "Promo",
  lastInboundAt: new Date("2026-06-10T10:00:00Z"),
  ...over,
});

describe("emitDeferredAdReferrals: freno por respuesta humana", () => {
  beforeEach(() => {
    emitir.mockClear();
    filas.rows = [fila()];
  });

  it("una persona ya contestó: no emite nada", async () => {
    const humano = vi.fn(async () => true);
    expect(await emitDeferredAdReferrals("org_1", ["ad_1"], NOW, store, () => true, humano)).toBe(0);
    expect(emitir).not.toHaveBeenCalled();
    // y se pregunta por esa conversación, desde el mensaje del anuncio
    expect(humano).toHaveBeenCalledWith("org_1", "cv_1", new Date("2026-06-10T10:00:00Z"));
  });

  it("nadie contestó (o solo la IA / una automatización): emite como siempre", async () => {
    const humano = vi.fn(async () => false);
    expect(await emitDeferredAdReferrals("org_1", ["ad_1"], NOW, store, () => true, humano)).toBe(1);
    expect(emitir).toHaveBeenCalledTimes(1);
  });

  it("el freno es por conversación: una atendida no detiene a otra", async () => {
    filas.rows = [fila(), fila({ contactId: "ct_2", conversationId: "cv_2" })];
    const humano = vi.fn(async (_o: string, conversationId: string) => conversationId === "cv_1");
    expect(await emitDeferredAdReferrals("org_1", ["ad_1"], NOW, store, () => true, humano)).toBe(1);
    expect(emitir).toHaveBeenCalledTimes(1);
    expect(emitir.mock.calls[0]?.[0]).toMatchObject({ contactId: "ct_2" });
  });

  it("si la consulta del freno falla, no revienta: devuelve 0 y registra el error", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const humano = vi.fn(async () => {
      throw new Error("db caída");
    });
    expect(await emitDeferredAdReferrals("org_1", ["ad_1"], NOW, store, () => true, humano)).toBe(0);
    expect(emitir).not.toHaveBeenCalled();
    err.mockRestore();
  });

  it("apagado o sin anuncios: no consulta nada", async () => {
    const humano = vi.fn(async () => false);
    expect(await emitDeferredAdReferrals("org_1", ["ad_1"], NOW, store, () => false, humano)).toBe(0);
    expect(await emitDeferredAdReferrals("org_1", [], NOW, store, () => true, humano)).toBe(0);
    expect(humano).not.toHaveBeenCalled();
  });
});
