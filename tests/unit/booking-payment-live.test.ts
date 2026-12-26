import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Enlaces de reserva (Paso 4) contra PostgreSQL REAL (`pnpm test:db`): una reserva de un evento que cobra queda
 * `pendiente_pago` y RETIENE su hueco; al vencer o fallar el pago el hueco se libera solo; al confirmarse el pago salen la
 * confirmación y los recordatorios (una sola vez) y queda la trazabilidad del cobro. Crea su PROPIA organización y la borra.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

const TZ = "America/Lima";
const DAY = [{ start: "09:00", end: "13:00" }];
const MIN = 60_000;

describe.skipIf(!live)("pagos y retención del hueco de reservas por enlace contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let ev: typeof import("@/server/agenda/event-types");
  let pay: typeof import("@/server/agenda/booking-payment");
  let manage: typeof import("@/server/agenda/booking-manage");
  let link: typeof import("@/server/agenda/booking-link");
  let queries: typeof import("@/server/agenda/queries");
  let service: typeof import("@/server/agenda/service");

  const tag = Date.now().toString(36);
  const org = `org_pg_${tag}`;
  const other = `org_px_${tag}`;
  let seq = 0;
  const nextPhone = () => `5197${String(1_000_000 + ++seq * 7919 + Math.floor(Math.random() * 5000)).padStart(7, "0")}`;

  // «Ahora»: el domingo 18 de octubre de 2026, 08:00 en Lima. Cada prueba usa SU día (`D`) para no pelear por horarios.
  const now = new Date(Date.UTC(2026, 9, 18, 13, 0));
  const later = (min: number) => new Date(now.getTime() + min * MIN);
  let D = 18;
  beforeEach(() => {
    D += 2;
  });
  const at = (h: number, m = 0, day = D) => new Date(Date.UTC(2026, 9, day, h + 5, m)).toISOString();
  const iso = (day = D) => new Date(Date.UTC(2026, 9, day)).toISOString().slice(0, 10);
  const visitor = () => ({ name: "Lucía Prueba", phone: nextPhone(), email: null, notes: null }) as Parameters<typeof ev.bookPublicEvent>[2];

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    ev = await import("@/server/agenda/event-types");
    pay = await import("@/server/agenda/booking-payment");
    manage = await import("@/server/agenda/booking-manage");
    link = await import("@/server/agenda/booking-link");
    queries = await import("@/server/agenda/queries");
    service = await import("@/server/agenda/service");

    for (const [id, slug] of [
      [org, `pg-${tag}`],
      [other, `px-${tag}`],
    ] as const) {
      await db.insert(schema.organization).values({ id, name: `Negocio ${id}`, slug });
      await db.insert(schema.calendarSettings).values({
        id: `cal_${id}`,
        organizationId: id,
        weeklyHours: { mon: DAY, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY, sun: DAY },
        slotMinutes: 30,
        bufferMinutes: 0,
        minNoticeHours: 0,
        maxDaysAhead: 30,
        timezone: TZ,
        connector: "enlace-fijo",
        meetingLink: "https://meet.ejemplo.com/sala",
      });
    }
    await db.insert(schema.pipelineStage).values({ id: `stg_${tag}`, organizationId: org, name: "Nuevo", position: 0, kind: "open", autoRole: "new" });
    await db.insert(schema.staff).values({ id: `stf_pg_${tag}`, organizationId: org, name: "Ana", createdAt: new Date(Date.UTC(2026, 0, 1)) });
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of [org, other]) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  });

  const PAID = { pricingMode: "deposit", priceCents: 2500, paymentInstructions: "Yape al 999 888 777. Envía tu comprobante." };

  /** Crea un evento (de este negocio, o del otro) y reserva un hueco con un visitante nuevo. */
  async function book(over: Record<string, unknown>, startUtc: string, bookNow: Date = now) {
    const name = `Evento ${tag}-${++seq}`;
    const event = await ev.createEventType(org, { name, minNoticeMinutes: 0, maxAdvanceDays: 120, ...over } as never);
    const found = await ev.resolvePublicEvent(`pg-${tag}`, event.slug);
    if (!found.ok) throw new Error(`no resuelve: ${found.reason}`);
    const booked = await ev.bookPublicEvent(found.ctx, startUtc, visitor(), bookNow);
    const token = decodeURIComponent(booked.managePath.replace("/cita/", ""));
    const id = link.verifyManageToken(token)!;
    return { event, found, booked, token, id };
  }
  const rowOf = async (id: string) => (await db.select().from(schema.booking).where(eq(schema.booking.id, id)))[0]!;
  const payOf = async (id: string) => (await db.select().from(schema.bookingPayment).where(eq(schema.bookingPayment.bookingId, id)))[0];
  const teamNotes = async (bookingId: string) =>
    (await db.select().from(schema.notifications).where(eq(schema.notifications.organizationId, org))).filter((n) => n.link?.includes(bookingId));
  const slotsOf = async (found: Awaited<ReturnType<typeof book>>["found"], day: number, when: Date) =>
    (await ev.eventAvailability(found.ctx, { fromISO: iso(day), toISO: iso(day) }, when)).days[0]?.slots.map((s) => s.time) ?? [];

  it("un evento gratis se confirma al instante, como siempre (sin cobro)", async () => {
    const { booked, id } = await book({}, at(9));
    expect(booked).toMatchObject({ confirmed: true, payment: null });
    expect((await rowOf(id)).status).toBe("agendada");
    expect(await payOf(id)).toBeUndefined();
  });

  it("un evento que cobra deja la reserva pendiente de pago, con su plazo y su cobro, y SIN confirmaciones todavía", async () => {
    const { booked, id, event } = await book(PAID, at(9));
    expect(booked.confirmed).toBe(false);
    expect(booked.meetingLink).toBeNull();
    expect(booked.payment).toMatchObject({
      status: "pending",
      mode: "deposit",
      amountCents: 2500,
      currency: "PEN",
      amountLabel: "S/ 25.00",
      instructions: PAID.paymentInstructions,
      holdExpiresAt: later(15).toISOString(),
    });
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "pendiente_pago", eventTypeId: event.id, source: "booking_link" });
    expect(row.holdExpiresAt?.toISOString()).toBe(later(15).toISOString());
    expect(await payOf(id)).toMatchObject({ organizationId: org, provider: "manual", mode: "deposit", amountCents: 2500, currency: "PEN", status: "pending", paidAt: null });
    // Nada de lo que sale al agendar: ni aviso al equipo, ni lead avanzado, ni publicación en Google.
    expect(await teamNotes(id)).toHaveLength(0);
    expect(row.calendarSyncStatus).toBeNull();
    expect((await link.listBookingChanges(org, id)).map((h) => h.kind)).toEqual(["created"]);
  });

  it("la retención ocupa el hueco: no se ofrece y una segunda reserva simultánea pierde (solo una gana)", async () => {
    const { found } = await book(PAID, at(9));
    expect(await slotsOf(found, D, now)).not.toContain("9:00 a.m.");
    expect(await slotsOf(found, D, now)).toContain("9:30 a.m.");
    await expect(ev.bookPublicEvent(found.ctx, at(9), visitor(), now)).rejects.toMatchObject({ code: "slot_taken" });

    // Dos personas pidiendo el mismo hueco libre a la vez: una sola queda con él.
    const results = await Promise.allSettled([
      ev.bookPublicEvent(found.ctx, at(10), visitor(), now),
      ev.bookPublicEvent(found.ctx, at(10), visitor(), now),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const rows = await db.select().from(schema.booking).where(eq(schema.booking.organizationId, org));
    expect(rows.filter((b) => b.scheduledAt.toISOString() === at(10) && b.status === "pendiente_pago")).toHaveLength(1);
  });

  it("al vencer el plazo el hueco vuelve a ofrecerse aunque el barrido no haya corrido, y reservar lo libera de verdad", async () => {
    const { found, id } = await book(PAID, at(9));
    // 14 min: sigue guardado. 16 min: ya no cuenta (sin barrido).
    expect(await slotsOf(found, D, later(14))).not.toContain("9:00 a.m.");
    expect(await slotsOf(found, D, later(16))).toContain("9:00 a.m.");
    expect((await rowOf(id)).status).toBe("pendiente_pago");
    // Otra persona lo reserva pasado el plazo: la retención vieja se suelta (el índice único ya no la cuenta).
    const second = await ev.bookPublicEvent(found.ctx, at(9), visitor(), later(16));
    expect(second.confirmed).toBe(false);
    expect(await rowOf(id)).toMatchObject({ status: "cancelada", holdExpiresAt: null });
    expect(await payOf(id)).toMatchObject({ status: "expired" });
    expect((await link.listBookingChanges(org, id)).map((h) => [h.kind, h.actor])).toEqual([["created", "client"], ["cancelled", "system"]]);
  });

  it("el barrido libera las retenciones vencidas (no las vigentes), deja el cobro vencido y es idempotente", async () => {
    const a = await book(PAID, at(9));
    const b = await book(PAID, at(10), later(10)); // vence 10 min después que la anterior
    expect(await pay.sweepPaymentHolds(later(5))).toBe(0);
    expect(await pay.sweepPaymentHolds(later(16))).toBeGreaterThanOrEqual(1);
    expect((await rowOf(a.id)).status).toBe("cancelada");
    expect((await payOf(a.id))?.status).toBe("expired");
    expect((await rowOf(b.id)).status).toBe("pendiente_pago"); // vence a los 25 min
    expect(await pay.sweepPaymentHolds(later(16))).toBe(0);
    expect(await pay.sweepPaymentHolds(later(26))).toBeGreaterThanOrEqual(1);
    expect((await rowOf(b.id)).status).toBe("cancelada");
    expect(await slotsOf(a.found, D, later(30))).toContain("9:00 a.m.");
  });

  it("la retención también cuenta contra el tope diario del evento, y deja de contar al vencer", async () => {
    const { found } = await book({ ...PAID, dailyBookingLimit: 1 }, at(9));
    expect(await slotsOf(found, D, now)).toEqual([]); // el día ya llegó a su tope
    await expect(ev.bookPublicEvent(found.ctx, at(10), visitor(), now)).rejects.toMatchObject({ code: "day_full" });
    expect(await slotsOf(found, D, later(16))).toContain("10:00 a.m.");
  });

  it("confirmar el pago agenda la cita y recién entonces salen el aviso y la confirmación con el enlace de gestión (una sola vez)", async () => {
    process.env.AUTOMATIONS = "on";
    const flows = await import("@/server/automation/flows");
    const schemas = await import("@/lib/automation-schemas");
    await db.insert(schema.template).values({ id: `tpl_p_${tag}`, organizationId: org, name: `cita_p_${tag}`, language: "es", category: "UTILITY", body: "Hola {{1}}. Tu cita: {{2}}", status: "approved" });
    const flow = await flows.createFlow(org, schemas.flowCreateSchema.parse({ name: `Confirmación ${tag}`, triggerType: "booking_created" }));
    await flows.createStep(org, flow.id, schemas.stepCreateSchema.parse({ stepType: "send_whatsapp", config: { templateId: `tpl_p_${tag}`, variables: ["{{nombre}}", "{{enlace_gestion}}"] }, positionY: 0 }));
    await flows.updateFlow(org, flow.id, { active: true });
    const queueOf = () => db.select().from(schema.automationQueue).where(eq(schema.automationQueue.flowId, flow.id));

    const before = (await queueOf()).length;
    const { id, booked } = await book(PAID, at(9));
    expect((await queueOf()).length).toBe(before); // pendiente de pago: no se programa nada

    const first = await pay.confirmBookingPayment({ organizationId: org, bookingId: id, reference: "OP-778899", actor: "team", now: later(5) });
    expect(first.changed).toBe(true);
    expect(await rowOf(id)).toMatchObject({ status: "agendada", holdExpiresAt: null });
    expect(await payOf(id)).toMatchObject({ status: "paid", reference: "OP-778899", confirmedBy: "team" });
    expect((await payOf(id))?.paidAt).toBeTruthy();
    // La confirmación del Paso 3 sale ahora, con el enlace `/cita/<token>` de ESTA reserva.
    const rows = (await queueOf()).filter((r) => r.bookingId === id);
    expect(rows).toHaveLength(1);
    expect((await teamNotes(id)).filter((n) => n.title === "Nueva reserva por enlace")).toHaveLength(1);
    // El historial no repite «creada».
    expect((await link.listBookingChanges(org, id)).map((h) => h.kind)).toEqual(["created"]);

    // Confirmar otra vez no repite nada.
    const again = await pay.confirmBookingPayment({ organizationId: org, bookingId: id, actor: "team", now: later(6) });
    expect(again.changed).toBe(false);
    expect((await queueOf()).filter((r) => r.bookingId === id)).toHaveLength(1);
    expect((await teamNotes(id)).filter((n) => n.title === "Nueva reserva por enlace")).toHaveLength(1);
    expect(booked.managePath).toMatch(/^\/cita\//);

    // El cliente ve su pago confirmado y ya puede gestionar la cita.
    const view = await manage.viewOf((await manage.resolveManagedBooking(link.signManageToken(id)))!, now);
    expect(view).toMatchObject({ status: "agendada", canCancel: true, canReschedule: true });
    expect(view.payment).toMatchObject({ status: "paid", reference: "OP-778899", instructions: null });
  });

  it("el pago confirmado que llega con la retención vencida pero sin barrer se acepta; ya liberada, se recupera si el hueco sigue libre", async () => {
    // (a) vencida, sin barrer: el hueco sigue siendo suyo.
    const a = await book(PAID, at(9));
    const lateA = await pay.confirmBookingPayment({ organizationId: org, bookingId: a.id, actor: "team", now: later(20) });
    expect(lateA.changed).toBe(true);
    expect((await rowOf(a.id)).status).toBe("agendada");

    // (b) ya liberada por el barrido y el hueco sigue libre: se recupera.
    const b = await book(PAID, at(10));
    await pay.sweepPaymentHolds(later(16));
    expect((await rowOf(b.id)).status).toBe("cancelada");
    const revived = await pay.confirmBookingPayment({ organizationId: org, bookingId: b.id, actor: "team", now: later(20) });
    expect(revived.changed).toBe(true);
    expect(await rowOf(b.id)).toMatchObject({ status: "agendada" });
    expect((await payOf(b.id))?.status).toBe("paid");

    // (c) liberada y otra persona ya tomó el hueco: no se recupera y la cita sigue cancelada.
    const c = await book(PAID, at(11));
    await pay.sweepPaymentHolds(later(16));
    await ev.bookPublicEvent(c.found.ctx, at(11), visitor(), later(17));
    await expect(pay.confirmBookingPayment({ organizationId: org, bookingId: c.id, actor: "team", now: later(20) })).rejects.toMatchObject({ code: "slot_taken" });
    expect((await rowOf(c.id)).status).toBe("cancelada");
    expect((await payOf(c.id))?.status).toBe("expired");
  });

  it("marcar el pago como fallido cancela la reserva y libera el hueco al instante; después ya no se puede confirmar", async () => {
    const { found, id } = await book(PAID, at(9));
    const r = await pay.failBookingPayment({ organizationId: org, bookingId: id, actor: "team", now: later(2) });
    expect(r.changed).toBe(true);
    expect(await rowOf(id)).toMatchObject({ status: "cancelada", holdExpiresAt: null });
    expect(await payOf(id)).toMatchObject({ status: "failed" });
    expect(await slotsOf(found, D, later(2))).toContain("9:00 a.m.");
    expect((await link.listBookingChanges(org, id)).map((h) => [h.kind, h.actor])).toEqual([["created", "client"], ["cancelled", "team"]]);
    // Idempotente, y un pago rechazado no se «confirma» después.
    expect((await pay.failBookingPayment({ organizationId: org, bookingId: id, actor: "team" })).changed).toBe(false);
    await expect(pay.confirmBookingPayment({ organizationId: org, bookingId: id, actor: "team", now: later(3) })).rejects.toMatchObject({ code: "not_allowed" });
    expect((await rowOf(id)).status).toBe("cancelada");
  });

  it("el cliente puede soltar su reserva sin pagar (aunque el evento no deje cancelar), pero no moverla", async () => {
    const { id, found } = await book({ ...PAID, allowClientCancel: false, allowClientReschedule: false }, at(9));
    // El reloj de la prueba es fijo (octubre); la retención se acerca al reloj real para que el enlace no la dé por vencida.
    await db.update(schema.booking).set({ holdExpiresAt: new Date(Date.now() + 10 * MIN) }).where(eq(schema.booking.id, id));
    const ctx = (await manage.resolveManagedBooking(link.signManageToken(id)))!;
    const view = await manage.viewOf(ctx, now);
    expect(view).toMatchObject({ status: "pendiente_pago", canCancel: true, canReschedule: false });
    expect(view.payment).toMatchObject({ status: "pending", instructions: PAID.paymentInstructions, amountLabel: "S/ 25.00" });
    expect(view.rescheduleMessage).toMatch(/esperando el pago/);
    await expect(manage.rescheduleByClient(ctx, at(10), now)).rejects.toMatchObject({ code: "not_allowed" });

    const done = await manage.cancelByClient(ctx, now);
    expect(done).toMatchObject({ status: "cancelada" });
    expect(await payOf(id)).toMatchObject({ status: "cancelled" });
    expect(await slotsOf(found, D, now)).toContain("9:00 a.m.");
  });

  it("abrir el enlace de una reserva cuyo plazo ya venció la libera y lo dice (sin esperar al barrido)", async () => {
    const { id } = await book(PAID, at(9));
    // Simula que pasó el tiempo: el plazo ya quedó atrás del reloj real.
    await db.update(schema.booking).set({ holdExpiresAt: new Date(Date.now() - 60_000) }).where(eq(schema.booking.id, id));
    const ctx = (await manage.resolveManagedBooking(link.signManageToken(id)))!;
    expect(ctx.booking.status).toBe("cancelada");
    const view = await manage.viewOf(ctx);
    expect(view).toMatchObject({ status: "cancelada" });
    expect(view.payment).toMatchObject({ status: "expired" });
  });

  it("mientras espera el pago, el equipo no la mueve, no la marca ni la cobra en Caja", async () => {
    const { id } = await book(PAID, at(9));
    await expect(service.rescheduleBooking({ organizationId: org, bookingId: id, startUtc: at(10), manual: true, now })).rejects.toMatchObject({ code: "not_allowed" });
    await expect(service.markBookingStatus({ organizationId: org, bookingId: id, status: "realizada" })).rejects.toMatchObject({ code: "not_allowed" });
    expect((await rowOf(id)).status).toBe("pendiente_pago");
  });

  it("el equipo ve el cobro en el listado de citas (con su estado y referencia) y solo el de su negocio", async () => {
    const { id } = await book(PAID, at(9));
    let item = (await queries.listBookings(org)).find((b) => b.id === id)!;
    expect(item).toMatchObject({ status: "pendiente_pago", holdExpiresAt: later(15).toISOString() });
    expect(item.payment).toMatchObject({ status: "pending", modeLabel: "Anticipo", amountLabel: "S/ 25.00", reference: null });
    await pay.confirmBookingPayment({ organizationId: org, bookingId: id, reference: "YAPE-1", actor: "team", now: later(3) });
    item = (await queries.listBookings(org)).find((b) => b.id === id)!;
    expect(item.payment).toMatchObject({ status: "paid", reference: "YAPE-1", confirmedBy: "team" });
    expect((await queries.listBookings(other)).map((b) => b.id)).not.toContain(id);
  });

  it("otro negocio no puede confirmar ni fallar un pago ajeno, ni su barrido toca lo que no es suyo", async () => {
    const { id } = await book(PAID, at(9));
    await expect(pay.confirmBookingPayment({ organizationId: other, bookingId: id, actor: "team", now: later(1) })).rejects.toMatchObject({ code: "not_found" });
    await expect(pay.failBookingPayment({ organizationId: other, bookingId: id, actor: "team" })).rejects.toMatchObject({ code: "not_found" });
    expect(await pay.getBookingPayment(other, id)).toBeNull();
    expect((await rowOf(id)).status).toBe("pendiente_pago");
    expect((await payOf(id))?.status).toBe("pending");
  });

  it("un evento que cobra sin decir cómo pagar no se puede reservar (no se agenda gratis por error)", async () => {
    const event = await ev.createEventType(org, { name: `Sin forma ${tag}`, pricingMode: "full_payment", priceCents: 9000, minNoticeMinutes: 0 } as never);
    expect(event.problem).toMatch(/cómo debe pagar/);
    expect(await ev.resolvePublicEvent(`pg-${tag}`, event.slug)).toEqual({ ok: false, reason: "unavailable" });
    // Al escribir cómo pagar queda disponible.
    await ev.updateEventType(org, event.id, { paymentInstructions: "Transferencia BCP 191-0000" });
    expect((await ev.resolvePublicEvent(`pg-${tag}`, event.slug)).ok).toBe(true);
  });

  it("pago completo: queda registrado como tal y el tiempo para pagar es el del evento", async () => {
    const { id, booked } = await book({ pricingMode: "full_payment", priceCents: 12000, paymentInstructions: "Yape 999", paymentHoldMinutes: 30 }, at(9));
    expect(booked.payment).toMatchObject({ mode: "full_payment", modeLabel: "Pago completo", amountLabel: "S/ 120.00", holdExpiresAt: later(30).toISOString() });
    expect(await payOf(id)).toMatchObject({ mode: "full_payment", amountCents: 12000 });
  });
});
