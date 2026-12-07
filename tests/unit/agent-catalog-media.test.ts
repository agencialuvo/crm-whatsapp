import { describe, expect, it, vi } from "vitest";
import {
  buildCatalogIndex,
  findCatalogItem,
  hasSendableGallery,
  MAX_CATALOG_INDEX,
  renderCatalogIndex,
} from "@/lib/agent/catalog-index";
import {
  MAX_MEDIA_PER_CONVERSATION,
  MAX_MEDIA_PER_TURN,
  pickGalleryMedia,
} from "@/lib/agent/gallery-send";
import { createPacer } from "@/lib/agent/pacing";
import { AgentAction, agentActionSchema, degradeAction } from "@/server/ai/actions";
import { buildAgentSystemPrompt } from "@/server/ai/prompts";

/**
 * Agente de IA — índice corto del catálogo (con su tope), acción `send_media` (contrato, elección de medios y
 * topes) y ritmo del turno (pausa entre mensajes). Lo puro; lo que toca la base está en `agent-catalog-media-live`.
 */

const svc = (id: string, name: string, over: Partial<{ priceCents: number; priceMode: "fixed" | "variable"; durationMinutes: number | null }> = {}) => ({
  id,
  name,
  priceCents: 2500,
  priceMode: "fixed" as const,
  durationMinutes: null,
  ...over,
});

describe("índice del catálogo", () => {
  const index = buildCatalogIndex({
    services: [
      svc("srv_a", "Corte", { durationMinutes: 30 }),
      svc("srv_b", "Asesoría", { priceCents: 0, priceMode: "variable" }),
      svc("srv_c", '  Limpieza\n  "profunda"  '),
    ],
    combos: [{ id: "cmb_a", name: "Paquete Fresh", priceCents: 9000, durationMinutes: 90 }],
    currency: "PEN",
    galleryCounts: new Map([
      ["srv_a", 3],
      ["cmb_a", 1],
    ]),
  });
  const text = renderCatalogIndex(index);

  it("una línea por ítem: referencia, nombre, precio, duración si la tiene y galería si tiene", () => {
    expect(index.items.map((i) => i.ref)).toEqual(["s1", "s2", "s3", "o1"]);
    expect(text).toMatch(/^s1: Corte · S\/\s?25\.00 · 30 min · 3 en galería$/m);
    expect(text).toMatch(/^o1: Paquete Fresh \(oferta\) · S\/\s?90\.00 · 90 min · 1 en galería$/m);
  });

  it("precio variable = «Precio a consultar», nunca un monto inventado; sin duración no se menciona", () => {
    expect(text).toMatch(/^s2: Asesoría · Precio a consultar$/m);
    expect(text).not.toMatch(/Asesoría · S\//);
  });

  it("los nombres que escribe el dueño quedan en una línea y sin comillas que cierren", () => {
    expect(text).toMatch(/^s3: Limpieza 'profunda' · /m);
    expect(text.split("\n")).toHaveLength(4);
  });

  it("sin ids largos ni descripciones", () => {
    expect(text).not.toContain("srv_");
    expect(text).not.toContain("cmb_");
  });

  it(`tope de ${MAX_CATALOG_INDEX} con el cierre «y N más»`, () => {
    const big = buildCatalogIndex({
      services: Array.from({ length: 45 }, (_, i) => svc(`srv_${i}`, `Servicio ${i}`)),
      combos: [{ id: "cmb_x", name: "X", priceCents: 1000, durationMinutes: null }],
      currency: "PEN",
    });
    expect(big.items).toHaveLength(MAX_CATALOG_INDEX);
    expect(big.omitted).toBe(6);
    expect(renderCatalogIndex(big)).toMatch(/\(y 6 más: si preguntan por otro, confírmalo con el equipo\)$/);
  });

  it("referencia sin distinguir mayúsculas; una inventada no existe; galería que enviar", () => {
    expect(findCatalogItem(index.items, " O1 ")?.id).toBe("cmb_a");
    expect(findCatalogItem(index.items, "s9")).toBeUndefined();
    expect(findCatalogItem(index.items, "srv_a")).toBeUndefined();
    expect(hasSendableGallery(index)).toBe(true);
    expect(hasSendableGallery(buildCatalogIndex({ services: [svc("s", "S")], combos: [], currency: "PEN" }))).toBe(false);
  });
});

describe("prompt del agente con el índice", () => {
  const base = {
    profile: {
      id: "ap_1",
      organizationId: "org_1",
      enabled: true,
      name: "Asistente",
      tone: null,
      instructions: null,
      escalationRules: null,
      greeting: null,
      replyCoalesceMs: null,
      replyPartPauseMs: null,
      typingIndicator: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    kb: [],
    stages: [{ name: "Nuevo" }],
  };
  const index = buildCatalogIndex({
    services: [svc("srv_a", "Corte", { durationMinutes: 30 })],
    combos: [],
    currency: "PEN",
    galleryCounts: new Map([["srv_a", 2]]),
  });

  it("el índice entra una sola vez; send_media solo si hay galería; redacción neutral", () => {
    const con = buildAgentSystemPrompt({ ...base, catalogIndex: index, mediaActions: true, agenda: true });
    expect(con).toContain("ÍNDICE DEL CATÁLOGO");
    expect(con.match(/s1: Corte/g)).toHaveLength(1);
    expect(con).toContain('"action":"send_media"');
    expect(con).toContain('"itemId"');
    expect(con.toLowerCase()).not.toMatch(/barber/);

    const sinGaleria = buildAgentSystemPrompt({ ...base, catalogIndex: index, mediaActions: false });
    expect(sinGaleria).toContain("ÍNDICE DEL CATÁLOGO");
    expect(sinGaleria).not.toContain("send_media");

    const sinIndice = buildAgentSystemPrompt({ ...base, mediaActions: true });
    expect(sinIndice).not.toContain("ÍNDICE DEL CATÁLOGO");
    expect(sinIndice).not.toContain("send_media");
  });
});

describe("acción send_media", () => {
  it("existe solo en los turnos con galería; count de 1 a 3", () => {
    const ok = { action: "send_media", itemId: "s1", count: 2, reply: "Mira" };
    expect(agentActionSchema(false, true).safeParse(ok).success).toBe(true);
    expect(agentActionSchema(true, true).safeParse(ok).success).toBe(true);
    expect(agentActionSchema(false, false).safeParse(ok).success).toBe(false);
    expect(agentActionSchema(true, false).safeParse(ok).success).toBe(false);
    expect(AgentAction.safeParse({ action: "send_media", itemId: "s1" }).success).toBe(true);
    expect(AgentAction.safeParse({ action: "send_media", itemId: "s1", count: 4 }).success).toBe(false);
    expect(AgentAction.safeParse({ action: "send_media", itemId: "s1", count: 0 }).success).toBe(false);
    expect(AgentAction.safeParse({ action: "send_media" }).success).toBe(false);
  });

  it("si no se puede ejecutar, degrada a su texto (o a nada)", () => {
    expect(degradeAction({ action: "send_media", itemId: "s9", reply: "Te cuento" })).toEqual({ action: "reply", text: "Te cuento" });
    expect(degradeAction({ action: "send_media", itemId: "s9" })).toEqual({ action: "none" });
  });
});

describe("qué medios de la galería salen", () => {
  const g = (...ids: [string, boolean][]) => ids.map(([mediaId, sendable]) => ({ mediaId, sendable }));
  const none = new Set<string>();

  it("en el orden de la galería, sin los que no se pueden enviar ahora", () => {
    expect(pickGalleryMedia({ gallery: g(["a", false], ["b", true], ["c", true]), count: 2, alreadySent: none, sentInWindow: 0 })).toEqual({
      mediaIds: ["b", "c"],
      reason: null,
    });
  });

  it(`máximo ${MAX_MEDIA_PER_TURN} por turno; count ausente = 1`, () => {
    const many = g(["a", true], ["b", true], ["c", true], ["d", true], ["e", true]);
    expect(pickGalleryMedia({ gallery: many, count: 3, alreadySent: none, sentInWindow: 0 }).mediaIds).toHaveLength(3);
    expect(pickGalleryMedia({ gallery: many, count: 99, alreadySent: none, sentInWindow: 0 }).mediaIds).toHaveLength(3);
    expect(pickGalleryMedia({ gallery: many, alreadySent: none, sentInWindow: 0 }).mediaIds).toEqual(["a"]);
  });

  it("no repite lo ya enviado en 24 h", () => {
    const r = pickGalleryMedia({ gallery: g(["a", true], ["b", true]), count: 3, alreadySent: new Set(["a"]), sentInWindow: 1 });
    expect(r.mediaIds).toEqual(["b"]);
    expect(pickGalleryMedia({ gallery: g(["a", true]), count: 1, alreadySent: new Set(["a"]), sentInWindow: 1 }).reason).toBe("nothing_new");
  });

  it(`tope de ${MAX_MEDIA_PER_CONVERSATION} por conversación en 24 h`, () => {
    const many = g(["a", true], ["b", true], ["c", true]);
    expect(pickGalleryMedia({ gallery: many, count: 3, alreadySent: none, sentInWindow: 9 }).mediaIds).toEqual(["a"]);
    expect(pickGalleryMedia({ gallery: many, count: 3, alreadySent: none, sentInWindow: 10 }).reason).toBe("conversation_cap");
  });

  it("sin nada enviable: no_gallery", () => {
    expect(pickGalleryMedia({ gallery: g(["a", false]), count: 1, alreadySent: none, sentInWindow: 0 }).reason).toBe("no_gallery");
    expect(pickGalleryMedia({ gallery: [], count: 1, alreadySent: none, sentInWindow: 0 }).reason).toBe("no_gallery");
  });
});

describe("ritmo del turno", () => {
  it("pausa entre mensajes, nunca antes del primero", async () => {
    const sleep = vi.fn(async () => {});
    const pacer = createPacer(1200, { sleep });
    await pacer();
    expect(sleep).not.toHaveBeenCalled();
    await pacer();
    await pacer();
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1200);
  });

  it("sin pausa en el Laboratorio ni con pausa 0", async () => {
    const sleep = vi.fn(async () => {});
    const lab = createPacer(1200, { skip: true, sleep });
    const cero = createPacer(0, { sleep });
    for (let i = 0; i < 3; i++) {
      await lab();
      await cero();
    }
    expect(sleep).not.toHaveBeenCalled();
  });

  describe("A4 — revisión de vigencia", () => {
    it("sin pausa no revisa nunca (el turno normal no paga nada)", async () => {
      const revisar = vi.fn(async () => true);
      const pacer = createPacer(0, { revisar });
      for (let i = 0; i < 3; i++) expect(await pacer()).toBe(true);
      expect(revisar).not.toHaveBeenCalled();
    });

    it("con pausa revisa tras dormir, nunca antes del primero", async () => {
      const orden: string[] = [];
      const sleep = vi.fn(async () => void orden.push("sleep"));
      const revisar = vi.fn(async () => (orden.push("revisar"), true));
      const pacer = createPacer(500, { sleep, revisar });
      await pacer();
      expect(orden).toEqual([]);
      await pacer();
      await pacer();
      expect(orden).toEqual(["sleep", "revisar", "sleep", "revisar"]);
    });

    it("si ya no está vigente devuelve false y corta TODO envío siguiente", async () => {
      const revisar = vi.fn().mockResolvedValueOnce(false);
      const pacer = createPacer(500, { sleep: async () => {}, revisar });
      expect(await pacer()).toBe(true);
      expect(await pacer()).toBe(false);
      expect(await pacer()).toBe(false);
      expect(revisar).toHaveBeenCalledTimes(1);
    });

    it("una revisión que lanza corta (mejor callar)", async () => {
      const pacer = createPacer(500, { sleep: async () => {}, revisar: async () => { throw new Error("db"); } });
      await pacer();
      expect(await pacer()).toBe(false);
    });

    it("revisarSiempre (galería): revisa entre medios aunque no haya pausa, desde el segundo", async () => {
      const revisar = vi.fn(async () => true);
      const pacer = createPacer(0, { revisar });
      await pacer({ revisarSiempre: true });
      expect(revisar).not.toHaveBeenCalled();
      await pacer({ revisarSiempre: true });
      await pacer({ revisarSiempre: true });
      expect(revisar).toHaveBeenCalledTimes(2);
    });

    it("el Laboratorio nunca revisa", async () => {
      const revisar = vi.fn(async () => false);
      const pacer = createPacer(500, { skip: true, revisar });
      for (let i = 0; i < 3; i++) expect(await pacer({ revisarSiempre: true })).toBe(true);
      expect(revisar).not.toHaveBeenCalled();
    });
  });
});
