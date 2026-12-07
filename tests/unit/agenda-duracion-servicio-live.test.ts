import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Etapa 2.2 contra PostgreSQL REAL (`pnpm test:db`): la duración REAL del servicio u oferta manda al ofrecer y
 * al reservar, también SIN anuncio. Una cita de 60 min no pisa una cita que empieza a la media hora; lo que se
 * ofreció recuerda para qué servicio era y la reserva usa exactamente eso; lo desactivado o archivado no se
 * agenda. Una sola silla (sin equipo) para que los cupos sean evidentes. Crea y borra su propia organización.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

const TZ = "America/Lima";
const ALL_DAY = [{ start: "09:00", end: "18:00" }];

describe.skipIf(!live)("duración real del servicio al ofrecer y reservar", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let agenda: typeof import("@/server/agenda/service");
  let availability: typeof import("@/server/agenda/availability");
  let agent: typeof import("@/server/agenda/agent");
  let offers: typeof import("@/server/agenda/offers");
  let slots: typeof import("@/lib/time/slots");

  const tag = Date.now().toString(36);
  const org = `org_dur_${tag}`;
  const contactId = `ct_dur_${tag}`;
  const convId = `cv_dur_${tag}`;
  const LARGO = `srv_largo_${tag}`;
  const CORTO = `srv_corto_${tag}`;
  const APAGADO = `srv_apagado_${tag}`;
  const ARCHIVADO = `srv_archivado_${tag}`;

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    agenda = await import("@/server/agenda/service");
    availability = await import("@/server/agenda/availability");
    agent = await import("@/server/agenda/agent");
    offers = await import("@/server/agenda/offers");
    slots = await import("@/lib/time/slots");

    await db.insert(schema.organization).values({ id: org, name: `Duración ${tag}`, slug: `dur-${tag}` });
    await db.insert(schema.calendarSettings).values({
      id: `cal_dur_${tag}`,
      organizationId: org,
      weeklyHours: { mon: ALL_DAY, tue: ALL_DAY, wed: ALL_DAY, thu: ALL_DAY, fri: ALL_DAY, sat: ALL_DAY, sun: ALL_DAY },
      slotMinutes: 30,
      bufferMinutes: 0,
      minNoticeHours: 0,
      maxDaysAhead: 14,
      timezone: TZ,
      connector: "enlace-fijo",
      meetingLink: "https://meet.ejemplo.com/sala",
    });
    await db.insert(schema.service).values([
      { id: LARGO, organizationId: org, name: "Corte y barba", priceCents: 5000, durationMinutes: 60 },
      { id: CORTO, organizationId: org, name: "Corte", priceCents: 3000, durationMinutes: 30 },
      { id: APAGADO, organizationId: org, name: "Tinte", priceCents: 3000, durationMinutes: 30, active: false },
      {
        id: ARCHIVADO,
        organizationId: org,
        name: "Viejo",
        priceCents: 3000,
        durationMinutes: 30,
        active: false,
        deletedAt: new Date(),
      },
    ]);
    await db.insert(schema.contact).values({ id: contactId, organizationId: org, name: "Cliente Duración", waIdentity: `dur-${tag}` });
    await db.insert(schema.conversation).values({ id: convId, organizationId: org, contactId });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  /** Instante UTC (ISO) de una hora local, `days` días después de hoy en Lima. */
  function local(days: number, hhmm: string): string {
    const day = slots.addDaysISO(slots.todayInTz(new Date(), TZ), days);
    return slots.zonedWallClockToUtc(day, hhmm, TZ)!.toISOString();
  }

  // D6: el agente no agenda dos citas vigentes al mismo contacto; cada reserva de apoyo es de un contacto nuevo.
  async function book(startUtc: string, over: Partial<Parameters<typeof agenda.createSessionBooking>[0]> = {}) {
    const nuevo = over.contactId ?? `ct_dur_${Math.random().toString(36).slice(2)}`;
    if (!over.contactId) {
      await db.insert(schema.contact).values({ id: nuevo, organizationId: org, name: "Cliente", waIdentity: nuevo });
    }
    return agenda.createSessionBooking({ organizationId: org, contactId: nuevo, startUtc, source: "ai", requireOffer: false, ...over });
  }

  const freeOn = async (days: number, target: { serviceId?: string }) => {
    const day = slots.addDaysISO(slots.todayInTz(new Date(), TZ), days);
    return (await availability.computeAvailability(org, { fromISO: day, toISO: day, ...target })).map((s) => s.startUtc);
  };

  it("con las 10:30 ocupadas, un servicio de 60 min NO se ofrece a las 10:00 (uno de 30 sí); reservarlo falla", async () => {
    await book(local(2, "10:30")); // la siguiente franja, ocupada

    // El servicio llega SIN duración: la agenda toma la suya del catálogo (antes usaba la franja de 30).
    const largo = await freeOn(2, { serviceId: LARGO });
    expect(largo).not.toContain(local(2, "10:00"));
    expect(largo).toContain(local(2, "09:00"));
    expect(largo).toContain(local(2, "09:30")); // 9:30–10:30 cabe justo

    expect(await freeOn(2, { serviceId: CORTO })).toContain(local(2, "10:00"));

    await expect(book(local(2, "10:00"), { serviceId: LARGO })).rejects.toMatchObject({ code: "slot_taken" });
  });

  it("la cita creada con un servicio dura lo que dura el servicio", async () => {
    const r = await book(local(3, "09:00"), { serviceId: LARGO });
    const [row] = await db.select().from(schema.booking).where(eq(schema.booking.id, r.booking.id));
    expect(row).toMatchObject({ serviceId: LARGO, durationMinutes: 60 });
  });

  it("el agente SIN anuncio: lo ofrecido recuerda su servicio y la reserva usa ese (aunque el turno diga otro)", async () => {
    const offered = await agent.offerSlots({ organizationId: org, conversationId: convId, serviceId: LARGO });
    expect(offered.ok).toBe(true);
    const saved = await offers.getOffers(org, convId);
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.every((o) => o.serviceId === LARGO && o.durationMinutes === 60)).toBe(true);

    // El turno de la reserva no dice nada (o dice otro servicio): manda lo ofrecido.
    const turn = await agent.bookSlot({
      organizationId: org,
      conversationId: convId,
      startUtc: saved[0]!.startUtc,
      serviceId: CORTO,
    });
    expect(turn.ok).toBe(true);
    const [row] = await db
      .select()
      .from(schema.booking)
      .where(eq(schema.booking.conversationId, convId));
    expect(row).toMatchObject({ serviceId: LARGO, durationMinutes: 60 });
  });

  it("sin servicio todo sigue como antes: franja estándar", async () => {
    const r = await book(local(4, "15:00"));
    const [row] = await db.select().from(schema.booking).where(eq(schema.booking.id, r.booking.id));
    expect(row).toMatchObject({ serviceId: null, durationMinutes: 30 });
  });

  it("un servicio desactivado o archivado no se agenda", async () => {
    await expect(book(local(5, "09:00"), { serviceId: APAGADO })).rejects.toMatchObject({ code: "invalid" });
    await expect(book(local(5, "09:00"), { serviceId: ARCHIVADO })).rejects.toMatchObject({ code: "invalid" });
  });
});
