import { priceLabel } from "@/lib/salon/format";

/**
 * Índice CORTO del catálogo para el prompt del agente. Puro: lo comparten el pipeline y sus pruebas.
 *
 * Una línea por servicio u oferta: referencia corta, nombre, precio, duración (si la tiene) y cuántos medios de su
 * galería se pueden enviar (si tiene). Sin descripciones: eso vive en el conocimiento del negocio. Las referencias
 * (`s1`, `s2`… servicios; `o1`, `o2`… ofertas) valen solo en ESE turno —la lista se arma en cada turno y se resuelve
 * en el mismo— y las usan `offer_slots.itemId` (agendar con su duración real) y `send_media.itemId` (enviar su
 * galería). El modelo no ve ids largos de la base: cuesta pocos tokens y una referencia inventada no coincide.
 *
 * Reemplaza a la lista de agenda de la Etapa 2.2 (`agenda-items`): un solo índice, sin duplicar líneas en el prompt.
 */

export type CatalogItemKind = "service" | "combo";

export type CatalogIndexItem = {
  /** Referencia corta del turno: `s1`, `s2`… (servicios) y `o1`, `o2`… (ofertas). */
  ref: string;
  kind: CatalogItemKind;
  id: string;
  name: string;
  /** Precio ya escrito: el monto o «Precio a consultar» (servicio de precio variable). Nunca un monto inventado. */
  priceLabel: string;
  /** Su duración propia; `null` = la franja estándar del negocio (no se menciona). */
  durationMinutes: number | null;
  /** Medios de su galería que se pueden enviar AHORA por WhatsApp (0 = sin galería que enviar). */
  galleryCount: number;
};

export type CatalogIndex = {
  items: CatalogIndexItem[];
  /** Cuántos quedaron fuera por el tope. */
  omitted: number;
};

/** Tope del índice en el prompt (~600 tokens): más que esto gasta tokens sin ayudar a elegir. */
export const MAX_CATALOG_INDEX = 40;

export const EMPTY_CATALOG_INDEX: CatalogIndex = { items: [], omitted: 0 };

type ServiceRow = {
  id: string;
  name: string;
  priceCents: number;
  priceMode: "fixed" | "variable";
  durationMinutes: number | null;
};
type ComboRow = { id: string; name: string; priceCents: number; durationMinutes: number | null };

/** Un nombre que escribió el dueño: una línea, sin comillas que cierren nada y acotado. */
function nombreEnUnaLinea(name: string): string {
  const limpio = name.replace(/\s+/g, " ").replace(/["“”]/g, "'").trim();
  return limpio.length > 60 ? `${limpio.slice(0, 60)}…` : limpio;
}

/**
 * Asigna las referencias y acota (servicios primero, luego ofertas; cada grupo en el orden recibido). Un nombre
 * vacío tras limpiarlo no entra. `galleryCounts` = medios enviables por id de servicio u oferta.
 */
export function buildCatalogIndex(input: {
  services: readonly ServiceRow[];
  combos: readonly ComboRow[];
  currency: string;
  galleryCounts?: ReadonlyMap<string, number>;
  max?: number;
}): CatalogIndex {
  const max = input.max ?? MAX_CATALOG_INDEX;
  const count = (id: string) => input.galleryCounts?.get(id) ?? 0;
  const services = input.services
    .map((s) => ({ ...s, name: nombreEnUnaLinea(s.name) }))
    .filter((s) => s.name)
    .map(
      (s, i): CatalogIndexItem => ({
        ref: `s${i + 1}`,
        kind: "service",
        id: s.id,
        name: s.name,
        priceLabel: priceLabel(s.priceMode, s.priceCents, input.currency),
        durationMinutes: s.durationMinutes && s.durationMinutes > 0 ? s.durationMinutes : null,
        galleryCount: count(s.id),
      })
    );
  const combos = input.combos
    .map((c) => ({ ...c, name: nombreEnUnaLinea(c.name) }))
    .filter((c) => c.name)
    .map(
      (c, i): CatalogIndexItem => ({
        ref: `o${i + 1}`,
        kind: "combo",
        id: c.id,
        name: c.name,
        // Las ofertas siempre tienen precio fijo.
        priceLabel: priceLabel("fixed", c.priceCents, input.currency),
        durationMinutes: c.durationMinutes && c.durationMinutes > 0 ? c.durationMinutes : null,
        galleryCount: count(c.id),
      })
    );
  const all = [...services, ...combos];
  return { items: all.slice(0, max), omitted: Math.max(0, all.length - max) };
}

/** Una línea por ítem: `s1: Corte y barba · S/ 50.00 · 60 min · 3 en galería`. */
export function renderCatalogIndex(index: CatalogIndex): string {
  const lines = index.items.map((i) =>
    [
      `${i.ref}: ${i.name}${i.kind === "combo" ? " (oferta)" : ""}`,
      i.priceLabel,
      i.durationMinutes ? `${i.durationMinutes} min` : null,
      i.galleryCount > 0 ? `${i.galleryCount} en galería` : null,
    ]
      .filter(Boolean)
      .join(" · ")
  );
  if (index.omitted > 0) {
    lines.push(`(y ${index.omitted} más: si preguntan por otro, confírmalo con el equipo)`);
  }
  return lines.join("\n");
}

/** El ítem de una referencia (`s1`, `O2`…), o `undefined` si no está en el índice de ESTE turno. */
export function findCatalogItem(
  items: readonly CatalogIndexItem[],
  ref: string | null | undefined
): CatalogIndexItem | undefined {
  const r = ref?.trim().toLowerCase();
  return r ? items.find((i) => i.ref === r) : undefined;
}

/** ¿Alguno tiene galería que enviar? Solo entonces existe la acción `send_media`. */
export function hasSendableGallery(index: CatalogIndex): boolean {
  return index.items.some((i) => i.galleryCount > 0);
}

export type BookingTarget = { serviceId?: string; comboId?: string; durationMinutes?: number };

/**
 * Para QUÉ cita se ofrecen horarios en este turno:
 *  - anuncio EXCLUSIVO → siempre el servicio u oferta del anuncio (el cliente no puede cambiarlo aquí);
 *  - si el modelo nombró un ítem del índice (`itemRef`) → ese, con su duración;
 *  - si no, el del anuncio (no exclusivo) o, sin anuncio, ninguno (franja estándar, como antes).
 * Una referencia que no está en el índice se ignora: nunca se agenda algo que el sistema no le dio al modelo.
 */
export function chooseBookingTarget(input: {
  adFlow: {
    exclusive: boolean;
    target: { kind: CatalogItemKind; id: string; durationMinutes: number | null } | null;
  } | null;
  itemRef?: string | null;
  items: readonly Pick<CatalogIndexItem, "ref" | "kind" | "id" | "durationMinutes">[];
}): BookingTarget {
  const ad = input.adFlow?.target ?? null;
  const fromAd: BookingTarget = ad
    ? {
        ...(ad.kind === "service" ? { serviceId: ad.id } : { comboId: ad.id }),
        ...(ad.durationMinutes ? { durationMinutes: ad.durationMinutes } : {}),
      }
    : {};
  if (ad && input.adFlow?.exclusive) return fromAd;
  const ref = input.itemRef?.trim().toLowerCase();
  const picked = ref ? input.items.find((i) => i.ref === ref) : undefined;
  if (picked) {
    return {
      ...(picked.kind === "service" ? { serviceId: picked.id } : { comboId: picked.id }),
      ...(picked.durationMinutes ? { durationMinutes: picked.durationMinutes } : {}),
    };
  }
  return fromAd;
}
