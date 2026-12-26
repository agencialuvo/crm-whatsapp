import { describe, expect, it } from "vitest";
import {
  absoluteUrl,
  buildJsonLd,
  dedupeKeywords,
  jsonLdScript,
  lengthTone,
  mergeSeo,
  normalizeSeo,
  polishSuggestion,
  resolveSeo,
  seoPatchSchema,
  shortText,
  EMPTY_SEO,
  SEO_LIMITS,
} from "@/lib/business-page-seo";
import { businessPagePatchSchema } from "@/lib/business-page";

const base = { name: "Barbería Rey", tagline: "Cortes con estilo", about: "Somos una barbería en Miraflores con más de diez barberos.", image: "/api/medios/med_1/archivo" };

describe("SEO de la Página de negocio", () => {
  it("normaliza lo guardado con tolerancia", () => {
    expect(normalizeSeo(null)).toEqual(EMPTY_SEO);
    expect(normalizeSeo("basura")).toEqual(EMPTY_SEO);
    const n = normalizeSeo({ title: "  Hola   mundo ", keywords: ["a", "A", "b", 3], imageMediaId: 7, summary: "" });
    expect(n.title).toBe("Hola mundo");
    expect(n.keywords).toEqual(["a", "b"]);
    expect(n.imageMediaId).toBeNull();
    expect(n.summary).toBeNull();
  });

  it("valida límites y rechaza campos desconocidos", () => {
    expect(seoPatchSchema.safeParse({ title: "x".repeat(SEO_LIMITS.title + 1) }).success).toBe(false);
    expect(seoPatchSchema.safeParse({ keywords: Array.from({ length: 9 }, (_, i) => `k${i}`) }).success).toBe(false);
    expect(seoPatchSchema.safeParse({ extra: 1 }).success).toBe(false);
    expect(seoPatchSchema.parse({ title: "", keywords: ["a", "a ", "b"] })).toEqual({ title: null, keywords: ["a", "b"] });
    // El parche de la página acepta `seo` y lo valida igual.
    expect(businessPagePatchSchema.safeParse({ seo: { description: "x".repeat(300) } }).success).toBe(false);
    expect(businessPagePatchSchema.safeParse({ seo: { description: "ok" } }).success).toBe(true);
  });

  it("mezcla: lo ausente conserva, vacío o null borra", () => {
    const cur = normalizeSeo({ title: "T", description: "D", keywords: ["x"] });
    expect(mergeSeo(cur, { description: null }).description).toBeNull();
    expect(mergeSeo(cur, { description: null }).title).toBe("T");
    expect(mergeSeo(cur, { keywords: [] }).keywords).toEqual([]);
  });

  it("hereda de la página lo que el negocio no escribió, sin inventar", () => {
    const r = resolveSeo(EMPTY_SEO, base, null);
    expect(r.title).toBe("Barbería Rey — Cortes con estilo");
    expect(r.description).toContain("barbería en Miraflores");
    expect(r.image).toBe(base.image);
    const own = resolveSeo(normalizeSeo({ title: "Propio", description: "Mi desc", summary: "Resumen" }), base, "/api/medios/med_2/archivo");
    expect(own).toMatchObject({ title: "Propio", description: "Mi desc", image: "/api/medios/med_2/archivo" });
    // Sin nada de nada: la descripción queda vacía en vez de inventarse.
    expect(resolveSeo(EMPTY_SEO, { name: "X", tagline: null, about: null, image: null }, null).description).toBeNull();
    // Sin descripción propia, el resumen la alimenta (recortado).
    expect(resolveSeo(normalizeSeo({ summary: "r".repeat(400) }), base, null).description!.length).toBeLessThanOrEqual(SEO_LIMITS.description);
  });

  it("recorta en palabra, cuenta longitudes y absolutiza rutas", () => {
    expect(shortText("uno dos tres cuatro", 12)).toBe("uno dos…");
    expect(shortText("corto", 10)).toBe("corto");
    expect(lengthTone(0, 30, 60)).toBe("empty");
    expect(lengthTone(10, 30, 60)).toBe("short");
    expect(lengthTone(45, 30, 60)).toBe("good");
    expect(lengthTone(80, 30, 60)).toBe("long");
    expect(absoluteUrl("https://lia.test", "/api/medios/x/archivo")).toBe("https://lia.test/api/medios/x/archivo");
    expect(absoluteUrl(null, "/api/x")).toBeNull();
    expect(absoluteUrl(null, "https://a.b/c.png")).toBe("https://a.b/c.png");
    expect(dedupeKeywords([" a ", "A", "", "b"])).toEqual(["a", "b"]);
  });

  it("arma datos estructurados solo con lo que existe y los escapa", () => {
    const seo = resolveSeo(normalizeSeo({ summary: "Barbería en Miraflores.", keywords: ["barbería"] }), base, null);
    const ld = buildJsonLd({ name: "Barbería Rey", url: "https://lia.test/negocio/rey", seo, address: null, phone: null, sameAs: [], services: [{ name: "Corte", description: null }] });
    expect(ld["@type"]).toBe("LocalBusiness");
    expect(ld.description).toBe("Barbería en Miraflores.");
    expect(ld).not.toHaveProperty("address");
    expect(ld).not.toHaveProperty("aggregateRating");
    expect(ld.keywords).toBe("barbería");
    expect(JSON.stringify(ld.hasOfferCatalog)).toContain("Corte");
    const out = jsonLdScript({ name: "</script><script>alert(1)</script>" });
    expect(out).not.toContain("</script>");
    expect(JSON.parse(out).name).toBe("</script><script>alert(1)</script>");
  });
});

describe("SEO avanzado", () => {
  it("JSON-LD suma reseñas reales, identidad, reserva e imágenes, y nada sin datos", () => {
    const seo = resolveSeo(normalizeSeo({ summary: "Barbería en Comas." }), base, "https://lia.test/a.png");
    const full = buildJsonLd({ name: "Rey", url: "https://lia.test/negocio/rey", seo, address: null, phone: null, sameAs: [], services: [], reviews: { average: 4.8, count: 12 }, logo: "https://lia.test/l.png", images: ["https://lia.test/a.png", "https://lia.test/b.png"], email: "a@b.pe", bookingUrl: "https://lia.test/negocio/rey" });
    expect(full["@id"]).toBe("https://lia.test/negocio/rey#negocio");
    expect(full.aggregateRating).toMatchObject({ ratingValue: 4.8, reviewCount: 12 });
    expect(full.image).toEqual(["https://lia.test/a.png", "https://lia.test/b.png"]);
    expect(JSON.stringify(full.potentialAction)).toContain("ReserveAction");
    const bare = buildJsonLd({ name: "Rey", url: null, seo: { ...seo, image: null }, address: null, phone: null, sameAs: [], services: [], reviews: { average: 0, count: 0 } });
    expect(bare).not.toHaveProperty("aggregateRating");
    expect(bare).not.toHaveProperty("potentialAction");
    expect(bare).not.toHaveProperty("@id");
  });

  it("pule la sugerencia: marca al final, sin el nombre en las palabras clave y sin gritos", () => {
    const out = polishSuggestion(
      { title: "Limpieza facial en Comas", description: "RESERVA TU CITA AHORA MISMO EN LA MEJOR BARBERÍA!!!", summary: "Rey es una barbería.", keywords: ["Barbería Rey", "corte en Comas", "Corte en comas", "ab"] },
      "Barbería Rey"
    );
    expect(out.title).toBe("Limpieza facial en Comas | Barbería Rey");
    expect(out.description).not.toContain("!!!");
    expect(out.description).not.toBe(out.description.toUpperCase());
    expect(out.keywords).toEqual(["corte en Comas"]);
    expect(polishSuggestion({ title: "Barbería Rey en Comas", description: "d", summary: "s", keywords: [] }, "Barbería Rey").title).toBe("Barbería Rey en Comas");
  });
});
