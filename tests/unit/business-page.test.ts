import { describe, expect, it } from "vitest";
import {
  businessPagePatchSchema,
  cleanSocials,
  hoursRows,
  mapHref,
  mapEmbedHref,
  durationLabel,
  rankByPopularity,
  groupServices,
  hasServiceCategories,
  normalizeUrl,
  pageFieldIssue,
  searchItems,
  summarizeReviews,
  telHref,
  visibleBlocks,
  PAGE_LIMITS,
  normalizeHiddenBlocks,
  normalizeExtra,
  effectivePrimary,
  primaryFirst,
  PAGE_BLOCKS,
  whatsappHref,
  resolveServiceAction,
  serviceWhatsappHref,
  type PublicBusinessPage,
} from "@/lib/business-page";
import { pageMatchesFilter } from "@/lib/artifacts";
import { AMENITY_OPTIONS, HEALTH_OPTIONS, checklistItems, cleanChecklist } from "@/lib/business-page-catalog";

const empty: PublicBusinessPage = {
  slug: "mi-negocio",
  name: "Mi negocio",
  tagline: null,
  gallery: [],
  items: [],
  services: [],
  servicesByPopularity: false,
  logoUrl: null,
  addressText: null,
  mapHref: null,
  mapEmbedUrl: null,
  aboutText: null,
  team: [],
  hours: null,
  contact: { phone: null, phoneHref: null, whatsappHref: null, email: null, socials: [] },
  policiesText: null,
  health: [],
  amenities: [],
  reviews: null,
};

const item = (name: string, description: string | null = null) => ({ name, description });

describe("enlaces seguros", () => {
  it("solo acepta http(s) y completa el esquema", () => {
    expect(normalizeUrl("mi-sitio.com")).toBe("https://mi-sitio.com/");
    expect(normalizeUrl("http://a.com/x")).toBe("http://a.com/x");
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeUrl("data:text/html,hola")).toBeNull();
    expect(normalizeUrl("hola mundo.com")).toBeNull();
    expect(normalizeUrl("localhost")).toBeNull();
    expect(normalizeUrl("")).toBeNull();
  });

  it("cleanSocials descarta canales desconocidos o inválidos", () => {
    expect(cleanSocials({ instagram: "instagram.com/lia", facebook: "javascript:x", foo: "https://x.com", tiktok: null })).toEqual({
      instagram: "https://instagram.com/lia",
    });
  });

  it("teléfono, WhatsApp y mapa", () => {
    expect(telHref("+51 987 654 321")).toBe("tel:+51987654321");
    expect(telHref("123")).toBeNull();
    expect(whatsappHref("+51 987-654-321")).toBe("https://wa.me/51987654321");
    expect(whatsappHref("12345")).toBeNull();
    expect(mapHref("https://maps.app.goo.gl/abc", "Calle 1")).toBe("https://maps.app.goo.gl/abc");
    expect(mapHref(null, "Av. Lima 123")).toBe("https://www.google.com/maps/search/?api=1&query=Av.%20Lima%20123");
    expect(mapHref("javascript:x", null)).toBeNull();
    expect(mapHref(null, "  ")).toBeNull();
  });
});

describe("validación al guardar", () => {
  it("el esquema es estricto, recorta y vuelve null lo vacío", () => {
    expect(businessPagePatchSchema.safeParse({ nope: 1 }).success).toBe(false);
    const ok = businessPagePatchSchema.parse({ slug: " Mi-Negocio ", aboutText: "  ", itemIds: ["a", "a", "b"], hiddenBlocks: ["team", "team"] });
    expect(ok.slug).toBe("mi-negocio");
    expect(ok.aboutText).toBeNull();
    expect(ok.itemIds).toEqual(["a", "b"]);
    expect(ok.hiddenBlocks).toEqual(["team"]);
    expect(businessPagePatchSchema.safeParse({ hiddenBlocks: ["otro"] }).success).toBe(false);
    expect(businessPagePatchSchema.safeParse({ coverMediaIds: Array.from({ length: PAGE_LIMITS.covers + 1 }, (_, i) => `m${i}`) }).success).toBe(false);
  });

  it("rechaza slugs reservados, cortos o con caracteres raros", () => {
    for (const slug of ["reservar", "api", "cita", "ab", "con espacio", "Ñandú"]) {
      expect(pageFieldIssue({ slug })?.field, slug).toBe("slug");
    }
    expect(pageFieldIssue({ slug: "mi-negocio-2" })).toBeNull();
  });

  it("valida correo, teléfono, WhatsApp, mapa y redes", () => {
    expect(pageFieldIssue({ email: "no-es-correo" })?.field).toBe("email");
    expect(pageFieldIssue({ phone: "12" })?.field).toBe("phone");
    expect(pageFieldIssue({ whatsapp: "12" })?.field).toBe("whatsapp");
    expect(pageFieldIssue({ mapUrl: "javascript:x" })?.field).toBe("mapUrl");
    expect(pageFieldIssue({ socials: { instagram: "javascript:x" } })?.field).toBe("socials.instagram");
    expect(pageFieldIssue({ socials: { myspace: "https://a.com" } })?.field).toBe("socials");
    expect(pageFieldIssue({ email: "a@b.co", phone: "+51 987 654 321", socials: { instagram: "https://instagram.com/x", tiktok: null } })).toBeNull();
  });
});

describe("bloques dinámicos", () => {
  it("una página vacía no muestra ningún bloque", () => {
    expect(Object.values(visibleBlocks(empty)).every((v) => !v)).toBe(true);
  });

  it("cada bloque aparece solo con datos", () => {
    const page: PublicBusinessPage = {
      ...empty,
      gallery: ["/api/medios/a/archivo"],
      items: [{ slug: "x", name: "X", description: null, color: null, durationMinutes: 30, modalityLabel: "Presencial", pricing: { mode: "free", priceCents: 0, currency: "PEN" }, staffName: null, href: "/reservar/o/x" }],
      mapHref: "https://maps.example.com/",
      aboutText: "Hola",
      team: [{ name: "Ana", photoUrl: null }],
      hours: [{ day: "Lunes", text: "9:00 a.m. – 6:00 p.m." }],
      contact: { ...empty.contact, email: "a@b.co" },
      policiesText: "Cancela con 24 h",
    };
    const v = visibleBlocks(page);
    expect([v.gallery, v.events, v.location, v.about, v.team, v.hours, v.contact, v.policies].every(Boolean)).toBe(true);
    // Lo opcional avanzado sigue oculto: esta página no tiene normas, comodidades ni reseñas.
    expect([v.health, v.amenities, v.reviews].some(Boolean)).toBe(false);
  });

  it("un bloque ocultado a propósito no se muestra aunque tenga datos", () => {
    const page: PublicBusinessPage = { ...empty, aboutText: "Hola", team: [{ name: "Ana", photoUrl: null }] };
    const v = visibleBlocks(page, ["about"]);
    expect(v.about).toBe(false);
    expect(v.team).toBe(true);
  });

  it("el contacto con solo redes cuenta como contacto", () => {
    const page: PublicBusinessPage = { ...empty, contact: { ...empty.contact, socials: [{ key: "instagram", label: "Instagram", url: "https://instagram.com/x" }] } };
    expect(visibleBlocks(page).contact).toBe(true);
  });
});

describe("buscador y horarios", () => {
  it("busca sin acentos ni mayúsculas en nombre y descripción", () => {
    const list = [item("Corte de cabello"), item("Asesoría", "Consulta inicial"), item("Barba")];
    expect(searchItems(list, "ASESORIA")).toHaveLength(1);
    expect(searchItems(list, "consulta")).toHaveLength(1);
    expect(searchItems(list, "  ")).toHaveLength(3);
    expect(searchItems(list, "zzz")).toHaveLength(0);
  });

  it("el horario sale en 12 h, de lunes a domingo, con «Cerrado»", () => {
    const rows = hoursRows({ mon: [{ start: "09:00", end: "13:00" }, { start: "15:00", end: "18:30" }], sat: [{ start: "00:00", end: "12:00" }] })!;
    expect(rows).toHaveLength(7);
    expect(rows[0]).toEqual({ day: "Lunes", text: "9:00 a.m. – 1:00 p.m. y 3:00 p.m. – 6:30 p.m." });
    expect(rows[1]).toEqual({ day: "Martes", text: "Cerrado" });
    expect(rows[5]).toEqual({ day: "Sábado", text: "12:00 a.m. – 12:00 p.m." });
  });

  it("sin ningún día abierto no hay bloque de horarios", () => {
    expect(hoursRows({})).toBeNull();
    expect(hoursRows(null)).toBeNull();
  });
});

describe("Artefactos", () => {
  it("la página entra en los filtros por estado, no en «Calendarios»", () => {
    expect(pageMatchesFilter("all", "paused")).toBe(true);
    expect(pageMatchesFilter("active", "active")).toBe(true);
    expect(pageMatchesFilter("active", "paused")).toBe(false);
    expect(pageMatchesFilter("paused", "paused")).toBe(true);
    expect(pageMatchesFilter("calendars", "active")).toBe(false);
  });
});

describe("Etapa 2 — normas, comodidades, trabajos y reseñas", () => {
  it("cleanChecklist deja solo ids conocidos y textos únicos y acotados", () => {
    const c = cleanChecklist({ keys: ["wifi", "wifi", "inventada"], custom: ["  Jardín  ", "jardín", "", "x".repeat(300)] }, AMENITY_OPTIONS);
    expect(c.keys).toEqual(["wifi"]);
    expect(c.custom).toHaveLength(2);
    expect(c.custom[0]).toBe("Jardín");
    expect(c.custom[1]).toHaveLength(100);
    expect(cleanChecklist(null, HEALTH_OPTIONS)).toEqual({ keys: [], custom: [] });
  });

  it("checklistItems ordena por catálogo y luego los propios", () => {
    const items = checklistItems({ keys: ["parking", "wifi"], custom: ["Jardín"] }, AMENITY_OPTIONS);
    expect(items.map((i) => i.key)).toEqual(["wifi", "parking", null]);
    expect(items[2]!.label).toBe("Jardín");
  });

  it("el esquema y la validación rechazan opciones desconocidas y exceso de ítems", () => {
    expect(pageFieldIssue({ healthRules: { keys: ["nada"], custom: [] } })?.field).toBe("healthRules");
    expect(pageFieldIssue({ amenities: { keys: [], custom: Array.from({ length: 13 }, (_, i) => `c${i}`) } })?.field).toBe("amenities");
    expect(pageFieldIssue({ healthRules: { keys: ["masks"], custom: ["Algo"] }, amenities: { keys: ["wifi"], custom: [] } })).toBeNull();
    expect(businessPagePatchSchema.safeParse({ healthRules: { keys: [], custom: [], extra: 1 } }).success).toBe(false);
    expect(businessPagePatchSchema.safeParse({ coverMediaIds: Array.from({ length: PAGE_LIMITS.covers + 1 }, (_, i) => `m${i}`) }).success).toBe(false);
    expect(businessPagePatchSchema.parse({ hiddenBlocks: ["reviews", "health", "amenities"] }).hiddenBlocks).toHaveLength(3);
  });

  it("los bloques nuevos aparecen solo con datos y no si se ocultan", () => {
    expect(visibleBlocks(empty).health || visibleBlocks(empty).amenities || visibleBlocks(empty).reviews).toBe(false);
    const page: PublicBusinessPage = {
      ...empty,
      health: [{ key: "masks", label: "x" }],
      amenities: [{ key: null, label: "Jardín" }],
      reviews: { average: 5, count: 1, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 }, items: [] },
    };
    const v = visibleBlocks(page);
    expect([v.health, v.amenities, v.reviews]).toEqual([true, true, true]);
    expect(visibleBlocks(page, ["reviews"]).reviews).toBe(false);
    expect(visibleBlocks({ ...page, reviews: { ...page.reviews!, count: 0 } }).reviews).toBe(false);
  });

  it("summarizeReviews calcula con datos reales y nunca inventa", () => {
    expect(summarizeReviews([])).toBeNull();
    expect(summarizeReviews([{ rating: 0 }, { rating: 6 }, { rating: 4.5 }])).toBeNull();
    const r = summarizeReviews([{ rating: 5, text: "Genial", author: "Ana" }, { rating: 4 }, { rating: 4, text: "  " }, { rating: 9 }])!;
    expect(r.count).toBe(3);
    expect(r.average).toBe(4.3);
    expect(r.distribution).toEqual({ 1: 0, 2: 0, 3: 0, 4: 2, 5: 1 });
    expect(r.items).toEqual([{ author: "Ana", rating: 5, text: "Genial", date: null }]);
  });
});

describe("Página de negocio — servicios y eventos por separado", () => {
  const svc = { name: "Corte", action: "book" as const, description: null, durationMinutes: 30, priceText: "S/ 25.00", href: null, staff: [], images: [], category: null, popular: false };
  const ev = { slug: "corte", name: "Corte", description: null, color: null, durationMinutes: 30, modalityLabel: "Presencial", pricing: { mode: "free" as const, priceCents: 0, currency: "PEN" }, staffName: null, href: "/reservar/x/corte" };

  it("cada bloque aparece con sus propios datos y se oculta por separado", () => {
    expect([visibleBlocks(empty).services, visibleBlocks(empty).events]).toEqual([false, false]);
    const soloServicios = { ...empty, services: [svc] };
    expect([visibleBlocks(soloServicios).services, visibleBlocks(soloServicios).events]).toEqual([true, false]);
    const ambos = { ...empty, services: [svc], items: [ev] };
    expect([visibleBlocks(ambos, ["events"]).services, visibleBlocks(ambos, ["events"]).events]).toEqual([true, false]);
    expect([visibleBlocks(ambos, ["services"]).services, visibleBlocks(ambos, ["services"]).events]).toEqual([false, true]);
  });

  it("una configuración antigua sigue válida: «catalog» oculta ambos y «works» se descarta", () => {
    expect(normalizeHiddenBlocks(["catalog", "works", "reviews", "zzz"]).sort()).toEqual(["events", "reviews", "services"]);
    expect(businessPagePatchSchema.parse({ hiddenBlocks: ["catalog"] }).hiddenBlocks?.sort()).toEqual(["events", "services"]);
    expect(normalizeHiddenBlocks(null)).toEqual([]);
  });
});

describe("nombre público del negocio", () => {
  it("usa el nombre de la marca si ya lo escribió; si no, el de la organización", async () => {
    const { publicBusinessName } = await import("@/lib/branding");
    expect(publicBusinessName("Negocio de Ana Pérez", { name: "Studio Ana" })).toBe("Studio Ana");
    expect(publicBusinessName("Negocio de Ana Pérez", null)).toBe("Negocio de Ana Pérez");
    expect(publicBusinessName("Negocio de Ana Pérez", { name: "   " })).toBe("Negocio de Ana Pérez");
    expect(publicBusinessName("Negocio de Ana Pérez", { name: "LIA" })).toBe("Negocio de Ana Pérez");
  });
});

describe("mapa incrustado", () => {
  it("solo hay vista previa con una dirección, y siempre es de Google Maps", () => {
    expect(mapEmbedHref("Av. Lima 123, Miraflores")).toBe("https://www.google.com/maps?q=Av.%20Lima%20123%2C%20Miraflores&output=embed");
    expect(mapEmbedHref("   ")).toBeNull();
    expect(mapEmbedHref(null)).toBeNull();
    // Un texto con intento de inyección queda codificado: no puede salirse de la consulta.
    expect(mapEmbedHref('x" onload="y&z')).not.toContain('"');
  });
});

describe("duración en la lista de servicios", () => {
  it("se escribe corta", () => {
    expect(durationLabel(30)).toBe("30 min");
    expect(durationLabel(60)).toBe("1 h");
    expect(durationLabel(90)).toBe("1 h 30 min");
    expect(durationLabel(0)).toBe("0 min");
  });
});

describe("servicios más populares", () => {
  const list = [{ id: "a", name: "Barba" }, { id: "b", name: "Corte" }, { id: "c", name: "Cejas" }];
  it("va primero el más reservado; a igualdad, por nombre", () => {
    const r = rankByPopularity(list, new Map([["c", 9], ["b", 3], ["a", 3]]));
    expect(r.items.map((i) => i.id)).toEqual(["c", "a", "b"]);
    expect(r.byPopularity).toBe(true);
  });
  it("sin reservas la lista es alfabética y no se llama «populares»", () => {
    const r = rankByPopularity(list, new Map());
    expect(r.items.map((i) => i.name)).toEqual(["Barba", "Cejas", "Corte"]);
    expect(r.byPopularity).toBe(false);
  });
});

describe("servicios por categoría", () => {
  const sv = (name: string, category: string | null, popular = false) => ({ name, action: "book" as const, description: null, durationMinutes: 30, priceText: "S/ 10.00", href: null, staff: [], images: [], category, popular });
  it("sin categorías la lista es plana", () => {
    expect(hasServiceCategories([sv("A", null), sv("B", "  ")])).toBe(false);
    expect(hasServiceCategories([sv("A", null), sv("B", "Barba")])).toBe(true);
  });
  it("populares primero, luego categorías por nombre y al final «Otros servicios»", () => {
    const g = groupServices([sv("Corte+Barba", "Pack", true), sv("Corte", "Corte", true), sv("Perfilado", "corte"), sv("Barba", "Barba"), sv("Extra", null)]);
    expect(g.map((x) => x.title)).toEqual(["Servicios más populares", "Barba", "Corte", "Pack", "Otros servicios"]);
    expect(g[0]?.services.map((s) => s.name)).toEqual(["Corte+Barba", "Corte"]);
    // «Corte» y «corte» son la misma categoría (sin distinguir mayúsculas).
    expect(g.find((x) => x.title === "Corte")?.services.map((s) => s.name)).toEqual(["Corte", "Perfilado"]);
  });
  it("sin populares no hay grupo de populares", () => {
    expect(groupServices([sv("A", "X"), sv("B", "Y")]).map((x) => x.key)).toEqual(["cat:x", "cat:y"]);
  });
});

describe("nombre propio e imagen principal de la página", () => {
  it("la galería ya no se llama «portada»", () => {
    expect(PAGE_BLOCKS.gallery).toBe("Galería");
  });

  it("normaliza el nombre propio y la principal guardados", () => {
    const base = { actionMode: "per_service", itemActions: {} };
    expect(normalizeExtra(undefined)).toEqual({ pageName: null, primaryMediaId: null, ...base });
    expect(normalizeExtra({ pageName: "  Sede   Miraflores ", primaryMediaId: "med_2" })).toEqual({ pageName: "Sede Miraflores", primaryMediaId: "med_2", ...base });
    expect(normalizeExtra({ pageName: "   ", primaryMediaId: 5 })).toEqual({ pageName: null, primaryMediaId: null, ...base });
    expect(normalizeExtra({ pageName: "x".repeat(200) }).pageName).toHaveLength(PAGE_LIMITS.pageName);
  });

  it("el parche acepta pageName (vacío = marca) y primaryMediaId", () => {
    expect(businessPagePatchSchema.parse({ pageName: "" }).pageName).toBeNull();
    expect(businessPagePatchSchema.parse({ pageName: " Sede Sur " }).pageName).toBe("Sede Sur");
    expect(businessPagePatchSchema.safeParse({ pageName: "x".repeat(PAGE_LIMITS.pageName + 1) }).success).toBe(false);
    expect(businessPagePatchSchema.parse({ primaryMediaId: null }).primaryMediaId).toBeNull();
  });

  it("«Principal» no reordena: la marcada, o si no la primera; si desaparece, vuelve la primera", () => {
    const ids = ["a", "b", "c"];
    expect(effectivePrimary(ids, "b")).toBe("b");
    expect(effectivePrimary(ids, "zzz")).toBe("a");
    expect(effectivePrimary(ids, null)).toBe("a");
    expect(effectivePrimary([], "b")).toBeNull();
    // Para pintar: la principal primero y el resto en su orden; la lista original no se toca.
    const items = ids.map((id) => ({ id }));
    expect(primaryFirst(items, (i) => i.id, "c").map((i) => i.id)).toEqual(["c", "a", "b"]);
    expect(primaryFirst(items, (i) => i.id, null).map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(primaryFirst([], (i: { id: string }) => i.id, "c")).toEqual([]);
  });
});

describe("acción de los botones de servicio (Agendar / WhatsApp)", () => {
  it("sin ajustes, un servicio se comporta como «Agendar»", () => {
    expect(resolveServiceAction("per_service", undefined, undefined)).toBe("book");
    expect(normalizeExtra({}).actionMode).toBe("per_service");
  });

  it("«Según cada servicio»: manda el ajuste de la página y, si no, el del servicio", () => {
    expect(resolveServiceAction("per_service", "whatsapp", undefined)).toBe("whatsapp");
    expect(resolveServiceAction("per_service", "whatsapp", "book")).toBe("book");
    expect(resolveServiceAction("per_service", "book", "whatsapp")).toBe("whatsapp");
  });

  it("«Todos a agendar» y «Todos a WhatsApp» pisan al servicio y a los ajustes puntuales", () => {
    expect(resolveServiceAction("all_book", "whatsapp", "whatsapp")).toBe("book");
    expect(resolveServiceAction("all_whatsapp", "book", "book")).toBe("whatsapp");
  });

  it("normaliza lo guardado: descarta valores y modos inválidos", () => {
    const x = normalizeExtra({ actionMode: "otro", itemActions: { a: "whatsapp", b: "zzz", "": "book", c: 3 } });
    expect(x.actionMode).toBe("per_service");
    expect(x.itemActions).toEqual({ a: "whatsapp" });
  });

  it("el parche valida el modo y las acciones", () => {
    expect(businessPagePatchSchema.safeParse({ actionMode: "all_whatsapp", itemActions: { srv_1: "book" } }).success).toBe(true);
    expect(businessPagePatchSchema.safeParse({ actionMode: "nope" }).success).toBe(false);
    expect(businessPagePatchSchema.safeParse({ itemActions: { srv_1: "llamar" } }).success).toBe(false);
  });

  it("el enlace de WhatsApp lleva el nombre del servicio y no se arma sin número válido", () => {
    const href = serviceWhatsappHref("https://wa.me/51987654321?text=Hola", "Corte & barba");
    expect(href).toBe(`https://wa.me/51987654321?text=${encodeURIComponent("Hola, me interesa el servicio Corte & barba")}`);
    expect(serviceWhatsappHref(null, "Corte")).toBeNull();
    expect(serviceWhatsappHref("javascript:alert(1)", "Corte")).toBeNull();
    expect(serviceWhatsappHref("https://wa.me/12", "Corte")).toBeNull();
  });
});

describe("evento interno de un servicio", () => {
  it("el enlace se deriva del id y se reconoce de vuelta", async () => {
    const { implicitEventSlug, isImplicitEventSlug, serviceIdOfImplicitSlug } = await import("@/lib/event-types");
    expect(implicitEventSlug("srv_ABC123")).toBe("servicio-srv_abc123");
    expect(isImplicitEventSlug("servicio-srv_abc123")).toBe(true);
    expect(isImplicitEventSlug("corte-clasico")).toBe(false);
    expect(serviceIdOfImplicitSlug("Servicio-SRV_abc123")).toBe("srv_abc123");
    expect(serviceIdOfImplicitSlug("servicio-")).toBeNull();
    expect(serviceIdOfImplicitSlug("corte")).toBeNull();
  });
});

describe("ventana de reserva: franjas del día y enlaces", () => {
  it("clasifica las horas en 12 h en Mañana / Tarde / Noche", async () => {
    const { dayPart, endTimeLabel, stripDays } = await import("@/lib/booking-strip");
    expect(dayPart("10:30 a. m.")).toBe("morning");
    expect(dayPart("12:00 p. m.")).toBe("afternoon");
    expect(dayPart("5:59 p.m.")).toBe("afternoon");
    expect(dayPart("6:00 p. m.")).toBe("evening");
    expect(dayPart("12:15 a. m.")).toBe("morning");
    expect(endTimeLabel("10:30 a. m.", 30)).toBe("11:00 a. m.");
    expect(endTimeLabel("11:45 a. m.", 30)).toBe("12:15 p. m.");
    expect(stripDays("2026-12-28", "2026-12-25", "2027-01-01")).toEqual(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"]);
    expect(stripDays("2026-12-20", "2026-12-25", "2027-03-01")[0]).toBe("2026-12-25");
  });

  it("solo los enlaces /reservar/<negocio>/<evento> abren la ventana", async () => {
    const { bookingTarget } = await import("@/components/negocio-publico/booking-dialog");
    expect(bookingTarget("/reservar/mi-barberia/servicio-srv_1")).toEqual({ orgSlug: "mi-barberia", eventSlug: "servicio-srv_1" });
    expect(bookingTarget("https://wa.me/51987654321")).toBeNull();
    expect(bookingTarget("tel:+51961748590")).toBeNull();
    expect(bookingTarget("#reservas")).toBeNull();
  });
});

describe("extras disponibles de un servicio", () => {
  const extra = (id: string, cents: number, min: number, variable = false) => ({ id, name: id.toUpperCase(), description: null, priceText: variable ? "Precio a consultar" : `S/ ${cents / 100}`, priceCents: cents, variable, durationMinutes: min, imageUrl: null });

  it("normaliza lo elegido: cantidades de 1 a 5, sin ids ni valores inválidos", async () => {
    const { normalizePicks, parsePicksParam, picksToParam } = await import("@/lib/service-extras");
    expect(normalizePicks({ a: 2, b: 0, c: 99, d: "x", "": 1, e: 1.5 })).toEqual({ a: 2, c: 5 });
    expect(parsePicksParam("srv_b:1,srv_a:2,mal,srv_c:0")).toEqual({ srv_b: 1, srv_a: 2 });
    expect(picksToParam({ srv_b: 1, srv_a: 2 })).toBe("srv_a:2,srv_b:1");
    expect(parsePicksParam(null)).toEqual({});
  });

  it("suma duración y monto por cantidad, y señala lo que ya no se ofrece", async () => {
    const { resolvePicks, extrasNote } = await import("@/lib/service-extras");
    const offered = [extra("a", 300, 10), extra("b", 900, 30), extra("v", 0, 0, true)];
    const r = resolvePicks(offered, { a: 2, b: 1, z: 1 });
    expect(r.minutes).toBe(50);
    expect(r.cents).toBe(1500);
    expect(r.unknown).toEqual(["z"]);
    expect(r.variable).toBe(false);
    expect(resolvePicks(offered, { v: 1 }).variable).toBe(true);
    expect(extrasNote(r.lines)).toBe("Extras: A ×2 (S/ 3); B ×1 (S/ 9)");
    expect(extrasNote([])).toBeNull();
  });
});
