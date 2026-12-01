import { describe, expect, it } from "vitest";
import {
  checkGallerySelection,
  galleryProblemMessage,
  type GalleryCandidate,
} from "@/lib/salon/catalog-media";
import {
  comboInputSchema,
  comboPatchSchema,
  serviceInputSchema,
  servicePatchSchema,
} from "@/lib/salon/schemas";

/**
 * Etapa 2 (0106) — Galería del agente en Servicios y Ofertas: la regla pura de qué se puede enlazar, sus mensajes y
 * el campo `galleryMediaIds` de los contratos de alta y edición.
 */

const mid = (c: string) => `med_${c.repeat(20)}`;
const A = mid("a");
const B = mid("b");
const C = mid("c");

const cand = (id: string, over: Partial<GalleryCandidate> = {}): GalleryCandidate => ({
  id,
  name: `Archivo ${id.slice(4, 5)}`,
  kind: "image",
  status: "ready",
  noEnviable: false,
  ...over,
});

describe("checkGallerySelection", () => {
  it("imágenes y videos listos y enviables: sin problema; vacía también", () => {
    expect(checkGallerySelection([A, B], [cand(A), cand(B, { kind: "video" })])).toBeNull();
    expect(checkGallerySelection([], [])).toBeNull();
  });

  it("un medio que no está en la biblioteca de este negocio → gallery_media_not_found", () => {
    expect(checkGallerySelection([A, B], [cand(A)])).toEqual({
      code: "gallery_media_not_found",
      mediaId: B,
      name: null,
    });
  });

  it("PDF o subida sin confirmar → gallery_media_invalid", () => {
    expect(checkGallerySelection([A], [cand(A, { kind: "document" })])?.code).toBe("gallery_media_invalid");
    expect(checkGallerySelection([A], [cand(A, { status: "pending" })])?.code).toBe("gallery_media_invalid");
  });

  it("no enviable por WhatsApp → gallery_media_not_sendable, salvo si YA estaba en la galería", () => {
    const avif = cand(A, { noEnviable: true });
    expect(checkGallerySelection([A], [avif])?.code).toBe("gallery_media_not_sendable");
    expect(checkGallerySelection([A], [avif], [A])).toBeNull();
    // Lo perdonado es solo lo que ya estaba: uno nuevo no enviable sigue rechazándose.
    expect(checkGallerySelection([A, B], [avif, cand(B, { noEnviable: true })], [A])?.mediaId).toBe(B);
  });

  it("un video que se está optimizando se acepta (no es «no enviable»)", () => {
    expect(checkGallerySelection([C], [cand(C, { kind: "video", noEnviable: false })])).toBeNull();
  });

  it("devuelve el PRIMER problema en el orden elegido", () => {
    const r = checkGallerySelection([A, B], [cand(A, { kind: "document" })]);
    expect(r).toMatchObject({ code: "gallery_media_invalid", mediaId: A });
  });

  it("mensajes claros por código", () => {
    expect(galleryProblemMessage({ code: "gallery_media_not_found", mediaId: A, name: null })).toContain("ya no está");
    expect(galleryProblemMessage({ code: "gallery_media_invalid", mediaId: A, name: "Carta.pdf" })).toContain("«Carta.pdf»");
    expect(galleryProblemMessage({ code: "gallery_media_not_sendable", mediaId: A, name: "Foto.avif" })).toContain(
      "WhatsApp"
    );
  });
});

describe("galleryMediaIds en los contratos", () => {
  const service = { name: "Corte", priceCents: 3000 };
  const combo = { name: "Oferta", priceCents: 5000 };

  it("ausente no toca nada; [] vacía; hasta 6 en orden", () => {
    expect(serviceInputSchema.parse(service).galleryMediaIds).toBeUndefined();
    expect(serviceInputSchema.parse({ ...service, galleryMediaIds: [] }).galleryMediaIds).toEqual([]);
    const seis = ["a", "b", "c", "d", "e", "f"].map(mid);
    expect(servicePatchSchema.parse({ galleryMediaIds: seis }).galleryMediaIds).toEqual(seis);
    expect(comboInputSchema.parse({ ...combo, galleryMediaIds: [B, A] }).galleryMediaIds).toEqual([B, A]);
  });

  it("un PATCH solo con la galería es válido", () => {
    expect(servicePatchSchema.safeParse({ galleryMediaIds: [A] }).success).toBe(true);
    expect(comboPatchSchema.safeParse({ galleryMediaIds: [] }).success).toBe(true);
  });

  it("rechaza 7, repetidos e ids que no son de un medio", () => {
    const siete = ["a", "b", "c", "d", "e", "f", "g"].map(mid);
    expect(serviceInputSchema.safeParse({ ...service, galleryMediaIds: siete }).success).toBe(false);
    expect(comboPatchSchema.safeParse({ galleryMediaIds: [A, A] }).success).toBe(false);
    expect(servicePatchSchema.safeParse({ galleryMediaIds: ["stf_aaaaaaaaaaaaaaaaaaaa"] }).success).toBe(false);
    expect(servicePatchSchema.safeParse({ galleryMediaIds: [""] }).success).toBe(false);
  });
});
