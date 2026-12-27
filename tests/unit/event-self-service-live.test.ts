import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Enlaces de reserva (Paso 3) contra PostgreSQL REAL (`pnpm test:db`): el enlace de gestión opaco, cancelar y reprogramar
 * con las reglas del tipo de evento (plazo, habilitado, tope de cambios, tope diario, respiro, ventana), el historial de
 * cambios, el aislamiento entre negocios y los datos que la cita le presta a los mensajes. Crea su PROPIA organización
 * y la borra al final.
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

describe.skipIf(!live)("autogestión de citas por enlace contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let ev: typeof import("@/server/agenda/event-types");
  let manage: typeof import("@/server/agenda/booking-manage");
  let link: typeof import("@/server/agenda/booking-link");
  let queries: typeof import("@/server/agenda/queries");

  const tag = Date.now().toString(36);
  const org = `org_ss_${tag}`;
  const other = `org_sx_${tag}`;
  let seq = 0;
  const nextPhone = () => `5198${String(1_000_000 + Number(tag.length) + ++seq * 7919 + Math.floor(Math.random() * 5000)).padStart(7, "0")}`;

  // «Ahora»: el domingo 18 de octubre de 2026, 08:00 en Lima; todos los días abren de 9 a 13. Cada prueba usa SU día
  // (`D`, uno más que la anterior) para no pelearse por los mismos horarios con las demás.
  const now = new Date(Date.UTC(2026, 9, 18, 13, 0));
  let D = 18;
  beforeEach(() => {
    D += 2; // el día siguiente (D + 1) queda para lo que la propia prueba reserva a propósito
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
    manage = await import("@/server/agenda/booking-manage");
    link = await import("@/server/agenda/booking-link");
    queries = await import("@/server/agenda/queries");

    for (const [id, slug] of [
      [org, `ss-${tag}`],
      [other, `sx-${tag}`],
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
    await db.insert(schema.staff).values({ id: `stf_ss_${tag}`, organizationId: org, name: "Ana", createdAt: new Date(Date.UTC(2026, 0, 1)) });
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of [org, other]) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  });

  /** Crea un evento y reserva un hueco con un visitante nuevo; devuelve lo necesario para gestionarlo. */
  async function book(over: Record<string, unknown>, startUtc: string) {
    const name = `Evento ${tag}-${++seq}`;
    const event = await ev.createEventType(org, { name, minNoticeMinutes: 0, ...over } as never);
    const found = await ev.resolvePublicEvent(`ss-${tag}`, event.slug);
    if (!found.ok) throw new Error("no resuelve");
    const booked = await ev.bookPublicEvent(found.ctx, startUtc, visitor(), now);
    const token = decodeURIComponent(booked.managePath.replace("/cita/", ""));
    const ctx = await manage.resolveManagedBooking(token);
    if (!ctx) throw new Error("el enlace de gestión no resuelve");
    return { event, found, booked, token, ctx };
  }

  it("el enlace es opaco: una firma alterada o ajena no abre nada", async () => {
    const { token, ctx } = await book({}, at(9));
    expect(ctx.booking.source).toBe("booking_link");
    const [id, sig] = [token.slice(0, token.lastIndexOf(".")), token.slice(token.lastIndexOf(".") + 1)];
    expect(link.verifyManageToken(token)).toBe(id);
    expect(link.verifyManageToken(`${id}.${sig.slice(0, -1)}A`)).toBeNull();
    expect(link.verifyManageToken(`${id}x.${sig}`)).toBeNull();
    expect(link.verifyManageToken(id)).toBeNull();
    expect(link.verifyManageToken("")).toBeNull();
    expect(await manage.resolveManagedBooking(`${id}.${"a".repeat(sig.length)}`)).toBeNull();
    // La cita de otra reserva tampoco se abre con esta firma.
    const another = await book({}, at(10));
    expect(await manage.resolveManagedBooking(`${another.ctx.booking.id}.${sig}`)).toBeNull();
  });

  it("la página del cliente ve solo su cita, con la hora en 12 h y el plazo", async () => {
    const { ctx } = await book({ locationText: "Av. Larco 123" }, at(9));
    const view = await manage.viewOf(ctx, now);
    expect(view).toMatchObject({ status: "agendada", time: "9:00 a.m.", canCancel: true, canReschedule: true, locationText: "Av. Larco 123" });
    expect(view.organizationName).toBe(`Negocio ${org}`);
    // Nada interno hacia el cliente: ni ids de negocio, equipo o contacto.
    expect(JSON.stringify({ ...view, organizationName: "" })).not.toMatch(/org_|stf_|ct_|bk_/);
  });

  it("cancelar libera el horario, deja historial y avisa; cancelar de nuevo no se puede", async () => {
    const { ctx, found, event } = await book({}, at(9));
    const view = await manage.cancelByClient(ctx, now);
    expect(view.status).toBe("cancelada");
    // El horario vuelve a ofrecerse y otra persona lo puede reservar.
    const avail = await ev.eventAvailability(found.ctx, { fromISO: iso(), toISO: iso() }, now);
    expect(avail.days[0]?.slots.some((s) => s.time === "9:00 a.m.")).toBe(true);
    await expect(ev.bookPublicEvent(found.ctx, at(9), visitor(), now)).resolves.toMatchObject({ time: "9:00 a.m." });
    const history = await link.listBookingChanges(org, ctx.booking.id);
    expect(history.map((h) => [h.kind, h.actor])).toEqual([["created", "client"], ["cancelled", "client"]]);
    expect(event.id).toBeTruthy();
    // Con el mismo enlace ya no hay nada que cancelar.
    const fresh = (await manage.resolveManagedBooking(link.signManageToken(ctx.booking.id)))!;
    await expect(manage.cancelByClient(fresh, now)).rejects.toMatchObject({ name: "ManageError", code: "not_allowed" });
    // Y el equipo ve la cancelación en una notificación.
    const notes = await db.select().from(schema.notifications).where(eq(schema.notifications.organizationId, org));
    expect(notes.some((n) => n.title === "Cita cancelada por el cliente")).toBe(true);
  });

  it("un evento que no permite cancelar o reprogramar lo rechaza y no toca la cita", async () => {
    const { ctx } = await book({ allowClientCancel: false, allowClientReschedule: false }, at(9));
    const view = await manage.viewOf(ctx, now);
    expect(view).toMatchObject({ canCancel: false, canReschedule: false });
    expect(view.cancelMessage).toMatch(/Comunícate con el negocio/);
    await expect(manage.cancelByClient(ctx, now)).rejects.toMatchObject({ code: "not_allowed" });
    await expect(manage.rescheduleByClient(ctx, at(10), now)).rejects.toMatchObject({ code: "not_allowed" });
    await expect(manage.rescheduleOptions(ctx, {}, now)).rejects.toMatchObject({ code: "not_allowed" });
    const [row] = await db.select().from(schema.booking).where(eq(schema.booking.id, ctx.booking.id));
    expect(row).toMatchObject({ status: "agendada" });
    expect(row?.scheduledAt.toISOString()).toBe(at(9));
  });

  it("fuera del plazo no se puede (con el plazo del evento) y justo dentro sí", async () => {
    const { ctx } = await book({ selfServiceCutoffMinutes: 120 }, at(9)); // hasta las 7:00 a.m. del lunes
    const inTime = new Date(Date.UTC(2026, 9, D, 11, 55)); // 6:55 a.m. Lima
    const late = new Date(Date.UTC(2026, 9, D, 12, 5)); // 7:05 a.m. Lima
    expect((await manage.viewOf(ctx, inTime)).canCancel).toBe(true);
    const lateView = await manage.viewOf(ctx, late);
    expect(lateView).toMatchObject({ canCancel: false, canReschedule: false });
    expect(lateView.cancelMessage).toMatch(/plazo/i);
    await expect(manage.cancelByClient(ctx, late)).rejects.toMatchObject({ code: "not_allowed" });
    const [row] = await db.select().from(schema.booking).where(eq(schema.booking.id, ctx.booking.id));
    expect(row?.status).toBe("agendada");
  });

  it("reprogramar mueve la cita a un hueco real, ofrece el propio horario y deja historial", async () => {
    const { ctx, found } = await book({}, at(9));
    const options = await manage.rescheduleOptions(ctx, { fromISO: iso(), toISO: iso() }, now);
    // La propia cita no se bloquea a sí misma: su horario actual sigue apareciendo.
    expect(options.days[0]?.slots.some((s) => s.time === "9:00 a.m.")).toBe(true);
    const view = await manage.rescheduleByClient(ctx, at(11), now);
    expect(view).toMatchObject({ status: "agendada", time: "11:00 a.m.", canReschedule: true });
    // El 9:00 queda libre para otros y el 11:00 ocupado.
    const avail = await ev.eventAvailability(found.ctx, { fromISO: iso(), toISO: iso() }, now);
    const times = avail.days[0]!.slots.map((s) => s.time);
    expect(times).toContain("9:00 a.m.");
    expect(times).not.toContain("11:00 a.m.");
    const history = await link.listBookingChanges(org, ctx.booking.id);
    expect(history.map((h) => [h.kind, h.actor])).toEqual([["created", "client"], ["rescheduled", "client"]]);
    expect(history[1]).toMatchObject({ fromAt: at(9), toAt: at(11) });
    // El equipo lo ve en su lista, con el historial.
    const list = (await queries.listBookings(org)).find((b) => b.id === ctx.booking.id);
    expect(list?.changes).toHaveLength(2);
  });

  it("reprogramar a un hueco ocupado o fuera de la ventana se rechaza sin mover nada", async () => {
    const a = await book({ maxAdvanceDays: D - 18 + 1 }, at(9, 30));
    const b = await book({}, at(10));
    await expect(manage.rescheduleByClient(a.ctx, at(10), now)).rejects.toMatchObject({ code: "slot_taken" });
    // Más allá de la ventana máxima del evento (el día siguiente al de la cita es el último reservable).
    await expect(manage.rescheduleByClient(a.ctx, at(9, 30, D + 3), now)).rejects.toMatchObject({ code: "invalid" });
    const [row] = await db.select().from(schema.booking).where(eq(schema.booking.id, a.ctx.booking.id));
    expect(row?.scheduledAt.toISOString()).toBe(at(9, 30));
    expect(b.booked.time).toBe("10:00 a.m.");
  });

  it("moverla dentro del mismo día no choca con el tope diario, pero un día lleno rechaza", async () => {
    const e = await ev.createEventType(org, { name: `Tope ${tag}`, minNoticeMinutes: 0, dailyBookingLimit: 1 } as never);
    const found = await ev.resolvePublicEvent(`ss-${tag}`, e.slug);
    if (!found.ok) throw new Error("no resuelve");
    const monday = await ev.bookPublicEvent(found.ctx, at(9), visitor(), now);
    const tuesday = await ev.bookPublicEvent(found.ctx, at(9, 0, D + 1), visitor(), now);
    const tokenOf = (p: string) => decodeURIComponent(p.replace("/cita/", ""));
    const mCtx = (await manage.resolveManagedBooking(tokenOf(monday.managePath)))!;
    const tCtx = (await manage.resolveManagedBooking(tokenOf(tuesday.managePath)))!;
    // Ella misma no cuenta contra su tope.
    await expect(manage.rescheduleByClient(mCtx, at(11), now)).resolves.toMatchObject({ time: "11:00 a.m." });
    // Pasar la del martes a un lunes que ya tiene una cita del evento: día lleno.
    await expect(manage.rescheduleByClient(tCtx, at(12), now)).rejects.toMatchObject({ code: "day_full" });
    const [row] = await db.select().from(schema.booking).where(eq(schema.booking.id, tCtx.booking.id));
    expect(row?.scheduledAt.toISOString()).toBe(at(9, 0, D + 1));
  });

  it("el cliente solo puede mover su cita un número limitado de veces", async () => {
    const { ctx } = await book({}, at(9));
    const hours = [10, 11, 12];
    for (const h of hours) {
      const fresh = (await manage.resolveManagedBooking(link.signManageToken(ctx.booking.id)))!;
      await manage.rescheduleByClient(fresh, at(h), now);
    }
    const fresh = (await manage.resolveManagedBooking(link.signManageToken(ctx.booking.id)))!;
    const view = await manage.viewOf(fresh, now);
    expect(view.canReschedule).toBe(false);
    expect(view.rescheduleMessage).toMatch(/Comunícate con el negocio/);
    expect(view.canCancel).toBe(true);
    await expect(manage.rescheduleByClient(fresh, at(9, 30), now)).rejects.toMatchObject({ code: "not_allowed" });
  });

  it("el respiro del evento rige también al reprogramar", async () => {
    const e = await ev.createEventType(org, { name: `Respiro ${tag}`, minNoticeMinutes: 0, bufferBeforeMinutes: 30, bufferAfterMinutes: 30, staffId: `stf_ss_${tag}`, assignmentMode: "specific" } as never);
    const found = await ev.resolvePublicEvent(`ss-${tag}`, e.slug);
    if (!found.ok) throw new Error("no resuelve");
    const first = await ev.bookPublicEvent(found.ctx, at(9), visitor(), now);
    const second = await ev.bookPublicEvent(found.ctx, at(11), visitor(), now);
    const ctx2 = (await manage.resolveManagedBooking(decodeURIComponent(second.managePath.replace("/cita/", ""))))!;
    // Pegada a la primera (9:00–9:30 + respiro) no cabe; un poco más allá sí.
    await expect(manage.rescheduleByClient(ctx2, at(9, 30), now)).rejects.toMatchObject({ code: "slot_taken" });
    await expect(manage.rescheduleByClient(ctx2, at(10, 30), now)).resolves.toMatchObject({ time: "10:30 a.m." });
    expect(first.time).toBe("9:00 a.m.");
  });

  it("los datos para los mensajes: evento, lugar, profesional, respuestas y el enlace de gestión (y solo para citas por enlace)", async () => {
    const event = await ev.createEventType(org, {
      name: `Datos ${tag}`,
      minNoticeMinutes: 0,
      locationText: "Av. Larco 123",
      staffId: `stf_ss_${tag}`,
      assignmentMode: "specific",
      questions: [{ key: "q_motivo", type: "text", label: "Motivo", required: true }],
    } as never);
    const found = await ev.resolvePublicEvent(`ss-${tag}`, event.slug);
    if (!found.ok) throw new Error("no resuelve");
    const booked = await ev.bookPublicEvent(found.ctx, at(12), visitor(), now, { q_motivo: "Control" });
    const ctx = (await manage.resolveManagedBooking(decodeURIComponent(booked.managePath.replace("/cita/", ""))))!;
    const data = await link.bookingLinkContextFor(ctx.booking);
    expect(data).toMatchObject({ modalityLabel: "Presencial", place: "Av. Larco 123", staffName: "Ana", answers: "Motivo: Control" });
    expect(data?.manageUrl).toMatch(/\/cita\/.+\..+$/);
    expect(link.verifyManageToken(decodeURIComponent(data!.manageUrl.split("/cita/")[1]!))).toBe(ctx.booking.id);
    // Una cita manual (sin tipo de evento) no presta nada.
    expect(await link.bookingLinkContextFor({ ...ctx.booking, eventTypeId: null })).toBeNull();
  });

  it("aislamiento: un negocio no cambia ni ve las citas de otro, y borrar el tipo de evento no deja entrar", async () => {
    const { ctx } = await book({}, at(9));
    // El motor de otro negocio no encuentra la cita.
    const service = await import("@/server/agenda/service");
    await expect(service.cancelBooking({ organizationId: other, bookingId: ctx.booking.id })).rejects.toMatchObject({ code: "not_found" });
    expect((await queries.listBookings(other)).map((b) => b.id)).not.toContain(ctx.booking.id);
    expect(await link.listBookingChanges(other, ctx.booking.id)).toEqual([]);
    // Si se borra el tipo de evento, la cita ya no se gestiona por enlace (no hay reglas que aplicar).
    await db.delete(schema.eventType).where(eq(schema.eventType.id, ctx.event.id));
    expect(await manage.resolveManagedBooking(link.signManageToken(ctx.booking.id))).toBeNull();
  });
  describe("confirmación y recordatorio por las automatizaciones", () => {
    let flows: typeof import("@/server/automation/flows");
    let engine: typeof import("@/server/automation/engine");
    let worker: typeof import("@/server/automation/worker");
    let schemas: typeof import("@/lib/automation-schemas");

    beforeAll(async () => {
      process.env.AUTOMATIONS = "on";
      flows = await import("@/server/automation/flows");
      engine = await import("@/server/automation/engine");
      worker = await import("@/server/automation/worker");
      schemas = await import("@/lib/automation-schemas");
      await db.insert(schema.template).values({ id: `tpl_ok_${tag}`, organizationId: org, name: `cita_ok_${tag}`, language: "es", category: "UTILITY", body: "Hola {{1}}, {{2}}. Gestiona tu cita: {{3}}", status: "approved" });
      await db.insert(schema.template).values({ id: `tpl_no_${tag}`, organizationId: org, name: `cita_no_${tag}`, language: "es", category: "UTILITY", body: "Hola", status: "pending" });
    }, 60_000);

    const makeFlow = async (steps: { stepType: string; config: Record<string, unknown> }[]) => {
      const flow = await flows.createFlow(org, schemas.flowCreateSchema.parse({ name: `Confirmación ${tag}-${++seq}`, triggerType: "booking_created" }));
      for (const [i, st] of steps.entries()) await flows.createStep(org, flow.id, schemas.stepCreateSchema.parse({ ...st, positionY: i * 100 }));
      await flows.updateFlow(org, flow.id, { active: true });
      return flow.id;
    };
    const queueOf = (flowId: string) => db.select().from(schema.automationQueue).where(eq(schema.automationQueue.flowId, flowId));
    const deps = (nowAt?: Date) => {
      const sendTemplate = vi.fn(async () => ({ messageId: "msg_fake" }));
      const sendText = vi.fn(async () => ({ messageId: "msg_fake" }));
      const d: import("@/server/automation/engine").Deps = {
        ...worker.defaultDeps(),
        sendTemplate,
        sendText,
        waMessageIdOf: async () => null,
        ...(nowAt ? { now: () => nowAt } : {}),
      };
      return { d, sendTemplate, sendText };
    };

    it("quien reserva por el enlace (sin chat) recibe la plantilla aprobada con el evento, el lugar y su enlace de gestión", async () => {
      const flowId = await makeFlow([
        { stepType: "send_whatsapp", config: { templateId: `tpl_ok_${tag}`, variables: ["{{nombre}}", "{{evento}} en {{lugar}} el {{fecha}} a las {{hora}}", "{{enlace_gestion}}"] } },
      ]);
      const { booked, ctx } = await book({ locationText: "Av. Larco 123" }, at(9));
      const rows = await queueOf(flowId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "pending", bookingId: ctx.booking.id });

      const t = deps();
      expect(await engine.processRow(rows[0] as never, t.d)).toBe("completed");
      expect(t.sendText).not.toHaveBeenCalled();
      const [call] = t.sendTemplate.mock.calls as unknown as [[{ variables: string[] }]];
      const vars = call[0].variables;
      expect(vars[0]).toBe("Lucía Prueba");
      expect(vars[1]).toMatch(/^Evento .+ en Av\. Larco 123 el .+ a las 9:00 a\.m\.$/);
      // El enlace que recibe es el MISMO que se le mostró en pantalla y abre SU cita.
      expect(vars[2]).toBe(`${(process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "")}${booked.managePath}`);
      const token = decodeURIComponent(vars[2]!.split("/cita/")[1]!);
      expect(link.verifyManageToken(token)).toBe(ctx.booking.id);
    });

    it("un flujo con texto libre no puede escribirle a quien aún no tiene chat: queda omitido con su motivo", async () => {
      const flowId = await makeFlow([{ stepType: "send_whatsapp", config: { content: "Tu cita: {{enlace_gestion}}" } }]);
      const { ctx } = await book({}, at(9));
      expect(await queueOf(flowId)).toHaveLength(0);
      const logs = await db.select().from(schema.automationExecutionLog).where(eq(schema.automationExecutionLog.flowId, flowId));
      expect(logs.some((l) => l.status === "skipped" && JSON.stringify(l.metadata).includes("needs_template"))).toBe(true);
      expect(ctx.booking.id).toBeTruthy();
    });

    it("reprogramar rearma el recordatorio con la hora nueva y cancelar quita lo pendiente", async () => {
      const flowId = await makeFlow([
        { stepType: "wait_until", config: { anchor: "booking.scheduledAt", offsetMinutes: -60 } },
        { stepType: "send_whatsapp", config: { templateId: `tpl_ok_${tag}`, variables: ["{{nombre}}", "{{hora}}", "{{enlace_gestion}}"] } },
      ]);
      const { ctx } = await book({}, at(9));
      const first = await queueOf(flowId);
      expect(first).toHaveLength(1);
      await manage.rescheduleByClient(ctx, at(11), now);
      const afterMove = await queueOf(flowId);
      // La tarea de la hora vieja se cancela y se arma otra con la hora nueva.
      expect(afterMove.filter((r) => r.status === "pending")).toHaveLength(1);
      expect(afterMove.filter((r) => r.status === "pending")[0]?.dedupeKey).toContain(new Date(at(11)).getTime().toString());
      expect(afterMove.some((r) => r.status === "cancelled")).toBe(true);
      const fresh = (await manage.resolveManagedBooking(link.signManageToken(ctx.booking.id)))!;
      await manage.cancelByClient(fresh, now);
      expect((await queueOf(flowId)).filter((r) => r.status === "pending")).toHaveLength(0);
    });
  });
});
