import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Agenda del agente contra PostgreSQL REAL (`pnpm test:db`):
 *  - Paso 3: las ofertas caducan (24 h, horario pasado, servicio desactivado) y se borran al leerlas.
 *  - Paso 1 (D6): el agente no duplica citas (mismo contacto, vigente futura, mismo `isTest`); un reintento del
 *    mismo instante es idempotente; dos reservas simultáneas dejan UNA; el operador (`manual`) no se ve afectado.
 *  - Paso 2: reprogramar con `offer_slots(reschedule)` + `reschedule_booking` (objetivo de la cita real, máximo 2
 *    movimientos del agente, dos citas = handoff) y D7 (`book_slot` con otro servicio re-ofrece).
 * Una sola silla (sin equipo). Crea y borra su propia organización.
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

describe.skipIf(!live)("agenda del agente: ofertas que caducan, duplicados y reprogramación", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let agenda: typeof import("@/server/agenda/service");
  let agent: typeof import("@/server/agenda/agent");
  let offers: typeof import("@/server/agenda/offers");
  let slots: typeof import("@/lib/time/slots");

  const tag = Date.now().toString(36);
  const org = `org_agag_${tag}`;
  const CORTO = `srv_corto_${tag}`;
  const LARGO = `srv_largo_${tag}`;

  const ids = (name: string) => ({ contactId: `ct_${name}_${tag}`, convId: `cv_${name}_${tag}` });

  async function makeClient(name: string, isTest = false) {
    const { contactId, convId } = ids(name);
    await db.insert(schema.contact).values({ id: contactId, organizationId: org, name: `Cliente ${name}`, waIdentity: `${name}-${tag}` });
    await db.insert(schema.conversation).values({ id: convId, organizationId: org, contactId, isTest });
    return { contactId, convId };
  }

  beforeAll(async () => {
    ({ eq, and } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    agenda = await import("@/server/agenda/service");
    agent = await import("@/server/agenda/agent");
    offers = await import("@/server/agenda/offers");
    slots = await import("@/lib/time/slots");

    await db.insert(schema.organization).values({ id: org, name: `AgAg ${tag}`, slug: `agag-${tag}` });
    await db.insert(schema.calendarSettings).values({
      id: `cal_agag_${tag}`,
      organizationId: org,
      weeklyHours: { mon: ALL_DAY, tue: ALL_DAY, wed: ALL_DAY, thu: ALL_DAY, fri: ALL_DAY, sat: ALL_DAY, sun: ALL_DAY },
      slotMinutes: 30,
      bufferMinutes: 0,
      minNoticeHours: 0,
      maxDaysAhead: 21,
      timezone: TZ,
      connector: "enlace-fijo",
      meetingLink: "https://meet.ejemplo.com/sala",
    });
    await db.insert(schema.service).values([
      { id: CORTO, organizationId: org, name: "Corte", priceCents: 3000, durationMinutes: 30 },
      { id: LARGO, organizationId: org, name: "Corte y barba", priceCents: 5000, durationMinutes: 60 },
    ]);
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

  const bookingsOf = (contactId: string) =>
    db.select().from(schema.booking).where(and(eq(schema.booking.organizationId, org), eq(schema.booking.contactId, contactId)));

  async function insertOffer(convId: string, startUtc: string, over: { offeredAt?: Date; serviceId?: string | null } = {}) {
    await db.insert(schema.offeredSlot).values({
      id: `os_${Math.random().toString(36).slice(2)}`,
      organizationId: org,
      conversationId: convId,
      startUtc: new Date(startUtc),
      label: "x",
      serviceId: over.serviceId ?? null,
      durationMinutes: over.serviceId === LARGO ? 60 : over.serviceId === CORTO ? 30 : null,
      ...(over.offeredAt ? { offeredAt: over.offeredAt } : {}),
    });
  }

  // ───────────────────────── Paso 3 — caducidad de ofertas ─────────────────────────

  describe("caducidad de ofertas", () => {
    it("una oferta de más de 24 h no se devuelve, se borra y no se puede reservar", async () => {
      const { convId } = await makeClient("exp1");
      await insertOffer(convId, local(2, "10:00"), { offeredAt: new Date(Date.now() - 25 * 3_600_000) });
      await insertOffer(convId, local(2, "10:30")); // fresca
      const vigentes = await offers.getOffers(org, convId);
      expect(vigentes.map((o) => o.startUtc)).toEqual([local(2, "10:30")]);
      const restantes = await db.select().from(schema.offeredSlot).where(eq(schema.offeredSlot.conversationId, convId));
      expect(restantes).toHaveLength(1);

      const { contactId } = ids("exp1");
      await expect(
        agenda.createSessionBooking({ organizationId: org, contactId, conversationId: convId, startUtc: local(2, "10:00"), source: "ai", requireOffer: true })
      ).rejects.toMatchObject({ code: "slot_not_offered" });
    });

    it("un horario ya pasado se descarta aunque la oferta sea reciente", async () => {
      const { convId } = await makeClient("exp2");
      await insertOffer(convId, new Date(Date.now() - 3_600_000).toISOString());
      expect(await offers.getOffers(org, convId)).toEqual([]);
    });

    it("una oferta calculada para un servicio que se desactivó después ya no sirve", async () => {
      const BAJA = `srv_baja_${tag}`;
      await db.insert(schema.service).values({ id: BAJA, organizationId: org, name: "Baja", priceCents: 100, durationMinutes: 30 });
      const { convId } = await makeClient("exp3");
      await insertOffer(convId, local(3, "11:00"), { serviceId: BAJA });
      await insertOffer(convId, local(3, "11:30"), { serviceId: CORTO });
      expect(await offers.getOffers(org, convId)).toHaveLength(2);
      await db.update(schema.service).set({ active: false }).where(eq(schema.service.id, BAJA));
      const vigentes = await offers.getOffers(org, convId);
      expect(vigentes.map((o) => o.serviceId)).toEqual([CORTO]);
    });
  });

  // ───────────────────────── Paso 1 — guard de duplicados (D6) ─────────────────────────

  describe("guard de duplicados", () => {
    it("el agente agenda una vez; otro horario → already_booked con la cita existente; el mismo instante es idempotente", async () => {
      const { contactId, convId } = await makeClient("dup1");
      await insertOffer(convId, local(4, "10:00"));
      await insertOffer(convId, local(4, "11:00"));
      const primera = await agenda.createSessionBooking({
        organizationId: org, contactId, conversationId: convId, startUtc: local(4, "10:00"), source: "ai", requireOffer: true,
      });
      expect(primera.booking.status).toBe("agendada");

      // Otro horario ofrecido de nuevo: no se agenda una segunda.
      await insertOffer(convId, local(4, "11:00"));
      const err = await agenda
        .createSessionBooking({ organizationId: org, contactId, conversationId: convId, startUtc: local(4, "11:00"), source: "ai", requireOffer: true })
        .catch((e) => e);
      expect(err).toMatchObject({ code: "already_booked", existing: { bookingId: primera.booking.id, startUtc: local(4, "10:00") } });

      // Reintento del mismo instante (la oferta ya se borró): devuelve la misma cita, sin crear otra.
      const repetida = await agenda.createSessionBooking({
        organizationId: org, contactId, conversationId: convId, startUtc: local(4, "10:00"), source: "ai", requireOffer: true,
      });
      expect(repetida.booking.id).toBe(primera.booking.id);
      expect(await bookingsOf(contactId)).toHaveLength(1);

      // El texto del agente: avisa de la existente en vez de fallar.
      await insertOffer(convId, local(4, "12:00"));
      const turno = await agent.bookSlot({ organizationId: org, conversationId: convId, startUtc: local(4, "12:00") });
      expect(turno.ok).toBe(false);
      expect(turno.text).toMatch(/Ya tienes una cita agendada/);
    });

    it("dos reservas simultáneas del mismo contacto dejan UNA sola cita", async () => {
      const { contactId } = await makeClient("dup2");
      const res = await Promise.allSettled([
        agenda.createSessionBooking({ organizationId: org, contactId, startUtc: local(5, "10:00"), source: "ai", requireOffer: false }),
        agenda.createSessionBooking({ organizationId: org, contactId, startUtc: local(5, "12:00"), source: "ai", requireOffer: false }),
      ]);
      expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rechazada = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(rechazada.reason).toMatchObject({ code: "already_booked" });
      expect(await bookingsOf(contactId)).toHaveLength(1);
    });

    it("se cuenta por contacto, sin importar desde qué conversación se pida", async () => {
      const { contactId } = await makeClient("dup3");
      await agenda.createSessionBooking({ organizationId: org, contactId, startUtc: local(6, "10:00"), source: "ai", requireOffer: false });
      await expect(
        agenda.createSessionBooking({ organizationId: org, contactId, startUtc: local(6, "12:00"), source: "ai", requireOffer: false })
      ).rejects.toMatchObject({ code: "already_booked" });
    });

    it("el operador (manual) no se ve afectado: puede agendar otra al mismo contacto", async () => {
      const { contactId } = await makeClient("dup4");
      await agenda.createSessionBooking({ organizationId: org, contactId, startUtc: local(7, "10:00"), source: "manual", requireOffer: false });
      await agenda.createSessionBooking({ organizationId: org, contactId, startUtc: local(7, "12:00"), source: "manual", requireOffer: false });
      expect(await bookingsOf(contactId)).toHaveLength(2);
    });

    it("no cuentan: canceladas, pasadas sin cerrar ni realizadas; sí agenda de nuevo", async () => {
      const { contactId } = await makeClient("dup5");
      const base = { organizationId: org, contactId, kind: "session" as const, durationMinutes: 30, connector: "enlace-fijo" as const };
      await db.insert(schema.booking).values([
        { ...base, id: `bk_c_${tag}`, status: "cancelada", scheduledAt: new Date(local(8, "09:00")) },
        { ...base, id: `bk_p_${tag}`, status: "agendada", scheduledAt: new Date(Date.now() - 2 * 86_400_000) },
        { ...base, id: `bk_r_${tag}`, status: "realizada", scheduledAt: new Date(Date.now() - 5 * 86_400_000) },
      ]);
      const r = await agenda.createSessionBooking({ organizationId: org, contactId, startUtc: local(8, "10:00"), source: "ai", requireOffer: false });
      expect(r.booking.status).toBe("agendada");
    });

    it("una conversación de prueba solo choca con citas de prueba", async () => {
      const real = await makeClient("dup6");
      await agenda.createSessionBooking({ organizationId: org, contactId: real.contactId, startUtc: local(9, "10:00"), source: "ai", requireOffer: false });
      const prueba = await makeClient("dup7", true);
      const base = await agenda.createSessionBooking({
        organizationId: org, contactId: prueba.contactId, conversationId: prueba.convId, startUtc: local(9, "10:30"), source: "ai", requireOffer: false,
      });
      expect(base.booking.isTest).toBe(true);
      await expect(
        agenda.createSessionBooking({
          organizationId: org, contactId: prueba.contactId, conversationId: prueba.convId, startUtc: local(9, "11:00"), source: "ai", requireOffer: false,
        })
      ).rejects.toMatchObject({ code: "already_booked" });
    });
  });

  // ───────────────────────── Paso 2 — reprogramar ─────────────────────────

  describe("reprogramar con el agente", () => {
    async function conCita(name: string, days: number, hhmm: string, serviceId: string | null = CORTO) {
      const c = await makeClient(name);
      const r = await agenda.createSessionBooking({
        organizationId: org, contactId: c.contactId, startUtc: local(days, hhmm), source: "manual", requireOffer: false, serviceId,
      });
      return { ...c, booking: r.booking };
    }

    it("ofrece con el objetivo de la cita real (sin su propio horario), mueve y suma una reprogramación", async () => {
      const c = await conCita("rs1", 10, "10:00");
      const turno = await agent.offerSlots({ organizationId: org, conversationId: c.convId, reschedule: true, serviceId: LARGO });
      expect(turno.ok).toBe(true);
      const guardadas = await offers.getOffers(org, c.convId);
      expect(guardadas.length).toBeGreaterThan(0);
      // El objetivo es el de la cita (CORTO, 30), no el que mandó el modelo (LARGO).
      expect(guardadas.every((o) => o.serviceId === CORTO && o.durationMinutes === 30)).toBe(true);
      expect(guardadas.map((o) => o.startUtc)).not.toContain(local(10, "10:00"));

      // Se confirma antes de mover para comprobar que la hora nueva la limpia.
      await agenda.confirmBooking({ organizationId: org, bookingId: c.booking.id });
      const destino = guardadas[0]!.startUtc;
      const hecho = await agent.rescheduleSlot({ organizationId: org, conversationId: c.convId, startUtc: destino });
      expect(hecho.ok).toBe(true);
      const [row] = await bookingsOf(c.contactId);
      expect(row!.scheduledAt.toISOString()).toBe(destino);
      expect(row).toMatchObject({ agentReschedules: 1, confirmedAt: null, status: "agendada" });
      expect(await bookingsOf(c.contactId)).toHaveLength(1);
      // La oferta cumplió su propósito.
      expect(await offers.getOffers(org, c.convId)).toEqual([]);
    });

    it("pedir el instante en que ya está es un reintento: no cuenta ni mueve", async () => {
      const c = await conCita("rs2", 11, "10:00");
      await insertOffer(c.convId, local(11, "12:00"), { serviceId: CORTO });
      await agent.rescheduleSlot({ organizationId: org, conversationId: c.convId, startUtc: local(11, "12:00") });
      const again = await agent.rescheduleSlot({ organizationId: org, conversationId: c.convId, startUtc: local(11, "12:00") });
      expect(again.ok).toBe(true);
      const [row] = await bookingsOf(c.contactId);
      expect(row!.agentReschedules).toBe(1);
    });

    it("a la tercera vez el agente traspasa (handoff) y no mueve", async () => {
      const c = await conCita("rs3", 12, "10:00");
      for (const hhmm of ["11:00", "12:00"]) {
        await insertOffer(c.convId, local(12, hhmm), { serviceId: CORTO });
        const r = await agent.rescheduleSlot({ organizationId: org, conversationId: c.convId, startUtc: local(12, hhmm) });
        expect(r.ok).toBe(true);
      }
      // Ofrecer ya traspasa…
      const oferta = await agent.offerSlots({ organizationId: org, conversationId: c.convId, reschedule: true });
      expect(oferta).toMatchObject({ ok: false, handoff: true });
      // …y reservar un horario tampoco lo mueve.
      await insertOffer(c.convId, local(12, "15:00"), { serviceId: CORTO });
      const turno = await agent.rescheduleSlot({ organizationId: org, conversationId: c.convId, startUtc: local(12, "15:00") });
      expect(turno).toMatchObject({ ok: false, handoff: true });
      const [row] = await bookingsOf(c.contactId);
      expect(row).toMatchObject({ agentReschedules: 2 });
      expect(row!.scheduledAt.toISOString()).toBe(local(12, "12:00"));
    });

    it("dos citas vigentes → handoff por ambigüedad, sin mover ninguna", async () => {
      const c = await conCita("rs4", 13, "10:00");
      await agenda.createSessionBooking({ organizationId: org, contactId: c.contactId, startUtc: local(14, "10:00"), source: "manual", requireOffer: false });
      expect(await agent.offerSlots({ organizationId: org, conversationId: c.convId, reschedule: true })).toMatchObject({ ok: false, handoff: true });
      await insertOffer(c.convId, local(13, "15:00"), { serviceId: CORTO });
      expect(await agent.rescheduleSlot({ organizationId: org, conversationId: c.convId, startUtc: local(13, "15:00") })).toMatchObject({
        ok: false,
        handoff: true,
      });
      await expect(
        agenda.rescheduleForAgent({ organizationId: org, conversationId: c.convId, startUtc: local(13, "15:00") })
      ).rejects.toMatchObject({ code: "ambiguous_booking" });
      const filas = await bookingsOf(c.contactId);
      expect(filas.map((b) => b.agentReschedules)).toEqual([0, 0]);
    });

    it("sin cita vigente no hay nada que mover (no es traspaso)", async () => {
      const c = await makeClient("rs5");
      expect(await agent.offerSlots({ organizationId: org, conversationId: c.convId, reschedule: true })).toMatchObject({ ok: false });
      await insertOffer(c.convId, local(15, "10:00"));
      await expect(
        agenda.rescheduleForAgent({ organizationId: org, conversationId: c.convId, startUtc: local(15, "10:00") })
      ).rejects.toMatchObject({ code: "not_found" });
    });

    it("una oferta calculada para otro servicio no mueve la cita: se re-ofrece con el objetivo de la cita", async () => {
      const c = await conCita("rs6", 16, "10:00", CORTO);
      await insertOffer(c.convId, local(16, "14:00"), { serviceId: LARGO });
      const turno = await agent.rescheduleSlot({ organizationId: org, conversationId: c.convId, startUtc: local(16, "14:00") });
      expect(turno.ok).toBe(false);
      const nuevas = await offers.getOffers(org, c.convId);
      expect(nuevas.length).toBeGreaterThan(0);
      expect(nuevas.every((o) => o.serviceId === CORTO)).toBe(true);
      const [row] = await bookingsOf(c.contactId);
      expect(row!.scheduledAt.toISOString()).toBe(local(16, "10:00"));
      expect(row!.agentReschedules).toBe(0);
    });

    it("un horario que se ocupó entre medias → slot_taken y se re-ofrece; la cita no se mueve", async () => {
      const c = await conCita("rs7", 17, "10:00");
      await insertOffer(c.convId, local(17, "14:00"), { serviceId: CORTO });
      // Otro cliente lo toma antes.
      const otro = await makeClient("rs7b");
      await agenda.createSessionBooking({ organizationId: org, contactId: otro.contactId, startUtc: local(17, "14:00"), source: "manual", requireOffer: false });
      const turno = await agent.rescheduleSlot({ organizationId: org, conversationId: c.convId, startUtc: local(17, "14:00") });
      expect(turno.ok).toBe(false);
      expect(turno.text).toMatch(/ocupar/);
      const [row] = await bookingsOf(c.contactId);
      expect(row!.scheduledAt.toISOString()).toBe(local(17, "10:00"));
    });
  });

  // ───────────────────────── D7 — book_slot con otro servicio ─────────────────────────

  describe("book_slot con un itemId distinto al ofrecido (D7)", () => {
    it("no reserva el objetivo viejo: re-ofrece con el nuevo", async () => {
      const { contactId, convId } = await makeClient("d7");
      await agent.offerSlots({ organizationId: org, conversationId: convId, serviceId: LARGO });
      const ofrecidas = await offers.getOffers(org, convId);
      const turno = await agent.bookSlot({
        organizationId: org,
        conversationId: convId,
        startUtc: ofrecidas[0]!.startUtc,
        pedido: { serviceId: CORTO, durationMinutes: 30 },
      });
      expect(turno.ok).toBe(false);
      expect(await bookingsOf(contactId)).toHaveLength(0);
      const nuevas = await offers.getOffers(org, convId);
      expect(nuevas.every((o) => o.serviceId === CORTO && o.durationMinutes === 30)).toBe(true);

      // Con el mismo servicio sí reserva.
      const bien = await agent.bookSlot({
        organizationId: org,
        conversationId: convId,
        startUtc: nuevas[0]!.startUtc,
        pedido: { serviceId: CORTO, durationMinutes: 30 },
      });
      expect(bien.ok).toBe(true);
      expect(await bookingsOf(contactId)).toHaveLength(1);
    });
  });
});
