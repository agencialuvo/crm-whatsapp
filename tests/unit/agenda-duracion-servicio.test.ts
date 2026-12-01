import { describe, expect, it } from "vitest";
import {
  buildCatalogIndex,
  chooseBookingTarget,
  MAX_CATALOG_INDEX,
  renderCatalogIndex,
} from "@/lib/agent/catalog-index";
import { AgentAction } from "@/server/ai/actions";
import { offerTargetOf } from "@/server/agenda/offers";

/**
 * Etapa 2.2 — El agente dice QUÉ agenda y los horarios respetan su duración real (no solo cuando la
 * conversación llegó por un anuncio). Lo puro: la lista corta del prompt, la elección del servicio y la
 * memoria de la oferta.
 */

// Desde el índice del catálogo: las mismas referencias `s1`/`o1` sirven para agendar y para enviar la galería.
const index = buildCatalogIndex({
  services: [
    { id: "srv_largo", name: "Corte y barba", priceCents: 5000, priceMode: "fixed", durationMinutes: 60 },
    { id: "srv_corto", name: "Corte", priceCents: 3000, priceMode: "fixed", durationMinutes: null },
  ],
  combos: [{ id: "cmb_fresh", name: "Oferta Fresh", priceCents: 9000, durationMinutes: 90 }],
  currency: "PEN",
});
const items = index.items;

describe("lista de lo que se agenda", () => {
  it("referencias cortas por tipo y la duración solo si la tiene, sin ids largos", () => {
    expect(items.map((i) => i.ref)).toEqual(["s1", "s2", "o1"]);
    const text = renderCatalogIndex(index);
    expect(text).toMatch(/^s1: Corte y barba · .+ · 60 min$/m);
    expect(text).toMatch(/^s2: Corte · [^·]+$/m);
    expect(text).toMatch(/^o1: Oferta Fresh \(oferta\) · .+ · 90 min$/m);
    expect(text).not.toContain("srv_");
  });

  it("se acota para cuidar los tokens", () => {
    const many = buildCatalogIndex({
      services: Array.from({ length: 60 }, (_, i) => ({
        id: `srv_${i}`,
        name: `S${i}`,
        priceCents: 1000,
        priceMode: "fixed" as const,
        durationMinutes: 30,
      })),
      combos: [{ id: "cmb_x", name: "X", priceCents: 1000, durationMinutes: 30 }],
      currency: "PEN",
    });
    expect(many.items).toHaveLength(MAX_CATALOG_INDEX);
    expect(many.omitted).toBe(21);
  });
});

describe("chooseBookingTarget", () => {
  const adService = { kind: "service" as const, id: "srv_anuncio", durationMinutes: 45 };

  it("sin anuncio: el ítem que nombró el modelo, con SU duración", () => {
    expect(chooseBookingTarget({ adFlow: null, itemRef: "s1", items })).toEqual({
      serviceId: "srv_largo",
      durationMinutes: 60,
    });
    expect(chooseBookingTarget({ adFlow: null, itemRef: "O1", items })).toEqual({
      comboId: "cmb_fresh",
      durationMinutes: 90,
    });
    // Sin duración propia: solo el servicio; la agenda pone la franja estándar.
    expect(chooseBookingTarget({ adFlow: null, itemRef: "s2", items })).toEqual({ serviceId: "srv_corto" });
  });

  it("una referencia inventada se ignora (franja estándar, o el del anuncio)", () => {
    expect(chooseBookingTarget({ adFlow: null, itemRef: "s99", items })).toEqual({});
    expect(chooseBookingTarget({ adFlow: { exclusive: false, target: adService }, itemRef: "srv_largo", items })).toEqual({
      serviceId: "srv_anuncio",
      durationMinutes: 45,
    });
  });

  it("anuncio NO exclusivo: el cliente puede pedir otro; sin pedido, el del anuncio", () => {
    expect(chooseBookingTarget({ adFlow: { exclusive: false, target: adService }, itemRef: "s1", items })).toEqual({
      serviceId: "srv_largo",
      durationMinutes: 60,
    });
    expect(chooseBookingTarget({ adFlow: { exclusive: false, target: adService }, items })).toEqual({
      serviceId: "srv_anuncio",
      durationMinutes: 45,
    });
  });

  it("anuncio EXCLUSIVO: siempre el del anuncio", () => {
    expect(chooseBookingTarget({ adFlow: { exclusive: true, target: adService }, itemRef: "s1", items })).toEqual({
      serviceId: "srv_anuncio",
      durationMinutes: 45,
    });
  });
});

describe("contrato y memoria de la oferta", () => {
  it("offer_slots acepta itemId (opcional)", () => {
    expect(AgentAction.safeParse({ action: "offer_slots", itemId: "s1" }).success).toBe(true);
    expect(AgentAction.safeParse({ action: "offer_slots" }).success).toBe(true);
  });

  it("una oferta sabe para qué cita se calculó; una vieja (sin objetivo) no", () => {
    expect(
      offerTargetOf({ startUtc: "2026-12-02T15:00:00Z", label: "x", serviceId: "srv_largo", durationMinutes: 60 })
    ).toEqual({ serviceId: "srv_largo", comboId: null, durationMinutes: 60, staffId: null });
    expect(offerTargetOf({ startUtc: "2026-12-02T15:00:00Z", label: "x" })).toBeNull();
  });
});
