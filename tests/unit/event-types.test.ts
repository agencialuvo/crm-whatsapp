import { describe, expect, it } from "vitest";
import {
  effectiveBuffers,
  eventTypeCreateSchema,
  eventTypePatchSchema,
  isValidSlug,
  lastBookableDay,
  normalizeVisitorPhone,
  publicBookSchema,
  publicEventPath,
  slugify,
  visitorSchema,
  withinAdvanceWindow,
} from "@/lib/event-types";
import { bookableSlots, offerCandidates, openIntervals, targetBuffersMs, type AgendaSnapshot } from "@/server/agenda/availability";
import type { CalendarSettings } from "@/server/agenda/settings";

/**
 * Enlaces de reserva (Paso 1): reglas puras del tipo de evento y del visitante, y el respiro asimétrico que el
 * motor de huecos aprendió para ellos. La reserva contra Postgres (contacto, lead, cita, límite diario) se prueba
 * contra una base real en `event-types-live.test.ts`.
 */

describe("slug", () => {
  it("normaliza acentos, espacios y símbolos", () => {
    expect(slugify("Consulta Inicial — 30 min")).toBe("consulta-inicial-30-min");
    expect(slugify("  ¡Ñandú rápido!  ")).toBe("nandu-rapido");
  });
  it("rechaza slugs reservados, cortos o con formato inválido", () => {
    expect(isValidSlug("consulta-inicial")).toBe(true);
    expect(isValidSlug("api")).toBe(false);
    expect(isValidSlug("a")).toBe(false);
    expect(isValidSlug("Con Mayus")).toBe(false);
    expect(isValidSlug("-guion")).toBe(false);
  });
  it("la ruta pública escapa los segmentos", () => {
    expect(publicEventPath("mi-negocio", "consulta")).toBe("/reservar/mi-negocio/consulta");
  });
});

describe("esquema del tipo de evento", () => {
  const base = { name: "Consulta inicial" };
  it("aplica los valores por defecto", () => {
    const r = eventTypeCreateSchema.parse(base);
    expect(r).toMatchObject({
      status: "active",
      modality: "in_person",
      durationMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 0,
      assignmentMode: "auto",
      pricingMode: "free",
      priceCents: 0,
    });
  });
  it("una persona específica exige elegir a quién", () => {
    expect(eventTypeCreateSchema.safeParse({ ...base, assignmentMode: "specific" }).success).toBe(false);
    expect(eventTypeCreateSchema.safeParse({ ...base, assignmentMode: "specific", staffId: "stf_1" }).success).toBe(true);
  });
  it("gratis no lleva monto y de pago sí", () => {
    expect(eventTypeCreateSchema.safeParse({ ...base, pricingMode: "free", priceCents: 500 }).success).toBe(false);
    expect(eventTypeCreateSchema.safeParse({ ...base, pricingMode: "deposit", priceCents: 0 }).success).toBe(false);
    expect(eventTypeCreateSchema.safeParse({ ...base, pricingMode: "full_payment", priceCents: 5000 }).success).toBe(true);
  });
  it("respeta los rangos y rechaza campos desconocidos", () => {
    expect(eventTypeCreateSchema.safeParse({ ...base, durationMinutes: 1 }).success).toBe(false);
    expect(eventTypeCreateSchema.safeParse({ ...base, maxAdvanceDays: 0 }).success).toBe(false);
    expect(eventTypeCreateSchema.safeParse({ ...base, dailyBookingLimit: 0 }).success).toBe(false);
    expect(eventTypeCreateSchema.safeParse({ ...base, organizationId: "org_x" }).success).toBe(false);
  });
  it("editar exige al menos un campo", () => {
    expect(eventTypePatchSchema.safeParse({}).success).toBe(false);
    expect(eventTypePatchSchema.safeParse({ status: "paused" }).success).toBe(true);
  });
});

describe("el visitante", () => {
  it("normaliza el WhatsApp a dígitos con código de país", () => {
    expect(normalizeVisitorPhone("+51 999-888-777")).toBe("51999888777");
    expect(normalizeVisitorPhone("abc")).toBeNull();
    expect(normalizeVisitorPhone("123")).toBeNull();
  });
  it("valida nombre, correo opcional y notas", () => {
    const ok = visitorSchema.parse({ name: "Ana Pérez", phone: "51999888777", email: "", notes: "" });
    expect(ok).toMatchObject({ name: "Ana Pérez", phone: "51999888777", email: null, notes: null });
    expect(visitorSchema.safeParse({ name: "A", phone: "51999888777" }).success).toBe(false);
    // Nombre y apellido: una sola palabra no basta (evita confusiones entre clientes).
    expect(visitorSchema.safeParse({ name: "Ana", phone: "51999888777" }).success).toBe(false);
    expect(visitorSchema.safeParse({ name: "Ana Pérez", phone: "51999888777", email: "nope" }).success).toBe(false);
  });
  it("la reserva exige un instante ISO con zona", () => {
    const visitor = { name: "Ana Pérez", phone: "51999888777" };
    expect(publicBookSchema.safeParse({ startUtc: "2026-10-19T14:00:00.000Z", visitor }).success).toBe(true);
    expect(publicBookSchema.safeParse({ startUtc: "2026-10-19 14:00", visitor }).success).toBe(false);
  });
});

describe("ventana máxima por DÍA del negocio", () => {
  const TZ = "America/Lima";
  // 23:30 hora de Lima del 19 de octubre = 04:30 UTC del 20.
  const now = new Date("2026-10-20T04:30:00Z");
  it("hoy es el día del negocio, no el UTC", () => {
    expect(lastBookableDay(now, TZ, 7)).toBe("2026-10-26");
  });
  it("el último día entero entra, el siguiente no", () => {
    expect(withinAdvanceWindow(new Date("2026-10-27T04:59:00Z"), now, TZ, 7)).toBe(true); // 26 a las 23:59 Lima
    expect(withinAdvanceWindow(new Date("2026-10-27T05:00:00Z"), now, TZ, 7)).toBe(false); // 27 a las 00:00 Lima
  });
});

describe("respiro asimétrico", () => {
  it("el del evento convive con el del negocio: manda el mayor por lado", () => {
    expect(effectiveBuffers(10, { bufferBeforeMinutes: 0, bufferAfterMinutes: 30 })).toEqual({ before: 10, after: 30 });
    expect(targetBuffersMs(10, { bufferBeforeMinutes: 20, bufferAfterMinutes: 5 })).toEqual({
      before: 20 * 60_000,
      after: 10 * 60_000,
      chain: 20 * 60_000,
    });
  });
  it("sin respiro de evento el motor se comporta como siempre", () => {
    expect(targetBuffersMs(15, {})).toEqual({ before: 900_000, after: 900_000, chain: 900_000 });
    expect(targetBuffersMs(0, {})).toEqual({ before: 0, after: 0, chain: 0 });
  });
});

describe("el motor de huecos con respiro por evento", () => {
  const TZ = "America/Lima";
  const at = (h: number, m = 0) => Date.UTC(2026, 9, 19, h + 5, m);
  const iso = (h: number, m = 0) => new Date(at(h, m)).toISOString();
  const settings = {
    weeklyHours: { mon: [{ start: "09:00", end: "13:00" }] },
    slotMinutes: 30,
    bufferMinutes: 0,
    minNoticeHours: 0,
    maxDaysAhead: 7,
    timezone: TZ,
  } as unknown as CalendarSettings;
  const open = openIntervals(settings, "2026-10-19", "2026-10-19");
  // Una sola profesional con una cita de 10:00 a 10:30.
  const snapshot: AgendaSnapshot = {
    members: [{ id: "stf_ana", acceptsBookings: true, createdAtMs: 1, shifts: new Map() }],
    sessions: [{ id: "b1", staffId: "stf_ana", startMs: at(10), endMs: at(10, 30) }],
    blocks: [],
    providers: null,
  };
  /** Los mismos pasos que `computeAvailability`: candidatos con respiro + citas ensanchadas + filtro de cupos. */
  const run = (target: { bufferBeforeMinutes?: number; bufferAfterMinutes?: number }) => {
    const candidates = offerCandidates({
      settings,
      fromISO: "2026-10-19",
      toISO: "2026-10-19",
      snapshot,
      durationMinutes: 30,
      target,
    });
    const gap = targetBuffersMs(settings.bufferMinutes, target);
    const padded: AgendaSnapshot = {
      ...snapshot,
      sessions: snapshot.sessions.map((x) => ({ ...x, startMs: x.startMs - gap.after, endMs: x.endMs + gap.before })),
    };
    return bookableSlots({ candidates, open, snapshot: padded, durationMinutes: 30, target, now: new Date(at(7)), minNoticeHours: 0, timezone: TZ }).map(
      (x) => x.startUtc
    );
  };

  it("sin respiro solo se pierde la hora de la cita (9:30 y 10:30 quedan pegadas a ella)", () => {
    const r = run({});
    expect(r).toContain(iso(9, 30));
    expect(r).toContain(iso(10, 30));
    expect(r).not.toContain(iso(10));
  });
  it("«después» deja aire ANTES de la cita siguiente: 9:30 ya no cabe, 10:30 sí", () => {
    const r = run({ bufferAfterMinutes: 30 });
    expect(r).toContain(iso(9));
    expect(r).not.toContain(iso(9, 30));
    expect(r).toContain(iso(10, 30));
  });
  it("«antes» deja aire DESPUÉS de la cita previa: 10:30 ya no cabe, 9:30 sí", () => {
    const r = run({ bufferBeforeMinutes: 30 });
    expect(r).toContain(iso(9, 30));
    expect(r).not.toContain(iso(10, 30));
    expect(r).toContain(iso(11));
  });
});
