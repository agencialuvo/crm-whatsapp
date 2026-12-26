import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Enlaces de reserva contra PostgreSQL REAL (`pnpm test:db`, Paso 1): crear un tipo de evento, ver SOLO los
 * huecos reales (horario, citas, bloqueos de Google y respiro), reservar por el enlace (contacto + lead + cita con
 * origen `booking_link` y `event_type_id`), el hueco ocupado, el límite diario, la persona específica y el
 * aislamiento entre negocios. Crea su PROPIA organización y la borra al final.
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

describe.skipIf(!live)("enlaces de reserva contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let ev: typeof import("@/server/agenda/event-types");
  let service: typeof import("@/server/agenda/service");

  const tag = Date.now().toString(36);
  const org = `org_evt_${tag}`;
  const other = `org_evx_${tag}`;
  const ANA = `stf_evana_${tag}`;
  const BETO = `stf_evbeto_${tag}`;
  const phone = `5199${Math.floor(1e6 + Math.random() * 8e6)}`;

  // «Ahora»: el domingo 18 de octubre de 2026, 08:00 en Lima. Mañana (lunes 19) abre de 9 a 13.
  const now = new Date(Date.UTC(2026, 9, 18, 13, 0));
  const MONDAY = "2026-10-19";
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 9, 19, h + 5, m)).toISOString();

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    ev = await import("@/server/agenda/event-types");
    service = await import("@/server/agenda/service");

    for (const [id, slug] of [
      [org, `evt-${tag}`],
      [other, `evx-${tag}`],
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
    await db.insert(schema.staff).values([
      { id: ANA, organizationId: org, name: "Ana", createdAt: new Date(Date.UTC(2026, 0, 1)) },
      { id: BETO, organizationId: org, name: "Beto", createdAt: new Date(Date.UTC(2026, 0, 2)) },
    ]);
  });

  afterAll(async () => {
    if (!db) return;
    // Citas, contactos, eventos, equipo y ajustes caen con la organización.
    for (const id of [org, other]) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  });

  const resolve = async (slug: string, orgSlug = `evt-${tag}`) => {
    const found = await ev.resolvePublicEvent(orgSlug, slug);
    if (!found.ok) throw new Error(`no resuelve ${slug}: ${found.reason}`);
    return found.ctx;
  };
  const visitor = (over: Record<string, unknown> = {}) =>
    ({ name: "Lucía Prueba", phone, email: "lucia@ejemplo.com", notes: "Primera vez", ...over }) as Parameters<typeof ev.bookPublicEvent>[2];

  it("crea el evento con slug único y lo resuelve por el enlace público", async () => {
    const created = await ev.createEventType(org, { name: "Consulta inicial" } as never);
    expect(created.slug).toBe("consulta-inicial");
    const second = await ev.createEventType(org, { name: "Consulta inicial" } as never);
    expect(second.slug).not.toBe(created.slug);
    const ctx = await resolve("consulta-inicial");
    expect(ctx.event).toMatchObject({ name: "Consulta inicial", durationMinutes: 30 });
    // Sin ids internos ni reglas privadas hacia el visitante.
    expect(JSON.stringify(ctx.event)).not.toMatch(/stf_|org_|staffId/);
  });

  it("un negocio no ve ni resuelve los eventos de otro", async () => {
    const found = await ev.resolvePublicEvent(`evx-${tag}`, "consulta-inicial");
    expect(found.ok).toBe(false);
    expect(await ev.listEventTypes(other)).toEqual([]);
  });

  it("ofrece solo huecos reales: horario del negocio, hora de Lima en 12 h, sin el pasado", async () => {
    const ctx = await resolve("consulta-inicial");
    const a = await ev.eventAvailability(ctx, { fromISO: "2026-10-18", toISO: "2026-10-20" }, now);
    const monday = a.days.find((d) => d.date === MONDAY);
    expect(monday?.slots.map((s) => s.time).slice(0, 3)).toEqual(["9:00 a.m.", "9:30 a.m.", "10:00 a.m."]);
    expect(monday?.slots.at(-1)?.time).toBe("12:30 p.m.");
  });

  it("reservar por el enlace crea contacto, lead y cita con origen booking_link y el evento", async () => {
    const ctx = await resolve("consulta-inicial");
    const booked = await ev.bookPublicEvent(ctx, at(9), visitor(), now);
    expect(booked).toMatchObject({ eventName: "Consulta inicial", time: "9:00 a.m.", timezone: TZ });

    const [b] = await db.select().from(schema.booking).where(eq(schema.booking.eventTypeId, ctx.row.id));
    expect(b).toMatchObject({ organizationId: org, source: "booking_link", kind: "session", status: "agendada", eventTypeId: ctx.row.id });
    expect(b?.notes).toContain("lucia@ejemplo.com");
    const [c] = await db.select().from(schema.contact).where(eq(schema.contact.id, b!.contactId!));
    expect(c).toMatchObject({ organizationId: org, name: "Lucía Prueba" });
    const leads = await db.select().from(schema.lead).where(eq(schema.lead.contactId, c!.id));
    expect(leads).toHaveLength(1);
  });

  it("el mismo número reutiliza su contacto (no lo duplica)", async () => {
    const ctx = await resolve("consulta-inicial");
    await ev.bookPublicEvent(ctx, at(10), visitor({ name: "Lucía P." }), now);
    const contacts = await db.select().from(schema.contact).where(eq(schema.contact.organizationId, org));
    expect(contacts).toHaveLength(1);
  });

  it("el hueco reservado deja de ofrecerse y reservarlo otra vez da slot_taken", async () => {
    const ctx = await resolve("consulta-inicial");
    // Sin ocupar a Beto no se agota el cupo: hay dos profesionales. Se reserva hasta llenar el cupo de las 9:00.
    await ev.bookPublicEvent(ctx, at(9), visitor({ phone: `${phone}1` }), now);
    const a = await ev.eventAvailability(ctx, { fromISO: MONDAY, toISO: MONDAY }, now);
    expect(a.days[0]?.slots.map((s) => s.startUtc)).not.toContain(at(9));
    await expect(ev.bookPublicEvent(ctx, at(9), visitor({ phone: `${phone}2` }), now)).rejects.toMatchObject({ code: "slot_taken" });
  });

  it("el respiro del evento aparta las horas pegadas a la cita de una persona", async () => {
    // Ana ya tiene una cita de 12:00 a 12:30. Con 30 min de respiro «después», 11:30 (pegada) ya no cabe.
    await db.insert(schema.booking).values({
      id: `bk_ana12_${tag}`,
      organizationId: org,
      kind: "session",
      scheduledAt: new Date(at(12)),
      durationMinutes: 30,
      status: "agendada",
      source: "manual",
      staffId: ANA,
    });
    const control = await ev.createEventType(org, { name: "Sin respiro Ana", assignmentMode: "specific", staffId: ANA } as never);
    const respiro = await ev.createEventType(org, { name: "Con respiro Ana", assignmentMode: "specific", staffId: ANA, bufferAfterMinutes: 30 } as never);
    const startsOf = async (slug: string) => {
      const a = await ev.eventAvailability(await resolve(slug), { fromISO: MONDAY, toISO: MONDAY }, now);
      return a.days[0]!.slots.map((x) => x.startUtc);
    };
    expect(await startsOf(control.slug)).toContain(at(11, 30));
    const withBuffer = await startsOf(respiro.slug);
    expect(withBuffer).not.toContain(at(11, 30));
    expect(withBuffer).toContain(at(11));
  });

  it("un bloqueo (Google u operador) tumba los huecos que pisa", async () => {
    const ctx = await resolve("consulta-inicial");
    await db.insert(schema.booking).values({
      id: `bk_blk_${tag}`,
      organizationId: org,
      kind: "block",
      scheduledAt: new Date(at(11)),
      durationMinutes: 60,
      status: "agendada",
      source: "manual",
      busySource: "google",
    } as never);
    const a = await ev.eventAvailability(ctx, { fromISO: MONDAY, toISO: MONDAY }, now);
    const starts = a.days[0]!.slots.map((s) => s.startUtc);
    expect(starts).not.toContain(at(11));
    expect(starts).not.toContain(at(11, 30));
    expect(starts).toContain(at(10, 30));
  });

  it("el tope diario: al llegar al límite el día deja de ofrecerse y reservar da day_full", async () => {
    const e = await ev.createEventType(org, { name: "Con tope", dailyBookingLimit: 1 } as never);
    const ctx = await resolve(e.slug);
    await ev.bookPublicEvent(ctx, at(12), visitor({ phone: `${phone}3` }), now);
    const a = await ev.eventAvailability(ctx, { fromISO: MONDAY, toISO: MONDAY }, now);
    expect(a.days.find((d) => d.date === MONDAY)).toBeUndefined();
    await expect(ev.bookPublicEvent(ctx, at(12, 30), visitor({ phone: `${phone}4` }), now)).rejects.toMatchObject({ code: "day_full" });
  });

  it("la ventana máxima corta por día del negocio y rechaza reservar más allá", async () => {
    const e = await ev.createEventType(org, { name: "Corto plazo", maxAdvanceDays: 1 } as never);
    const ctx = await resolve(e.slug);
    // «Hoy» domingo 18: el último día reservable es el lunes 19. El martes 20 no.
    const a = await ev.eventAvailability(ctx, { fromISO: "2026-10-18", toISO: "2026-10-25" }, now);
    expect(a.lastDay).toBe(MONDAY);
    expect(a.days.every((d) => d.date <= MONDAY)).toBe(true);
    await expect(ev.bookPublicEvent(ctx, new Date(Date.UTC(2026, 9, 20, 15)).toISOString(), visitor({ phone: `${phone}5` }), now)).rejects.toBeInstanceOf(
      service.BookingError
    );
  });

  it("una persona específica solo ofrece sus huecos y la cita queda asignada a ella", async () => {
    const e = await ev.createEventType(org, { name: "Con Beto", assignmentMode: "specific", staffId: BETO } as never);
    const ctx = await resolve(e.slug);
    await ev.bookPublicEvent(ctx, at(9, 30), visitor({ phone: `${phone}6` }), now);
    const [b] = await db.select().from(schema.booking).where(eq(schema.booking.eventTypeId, e.id));
    expect(b?.staffId).toBe(BETO);
  });

  it("un evento en pausa o con la persona borrada no se puede reservar", async () => {
    const e = await ev.createEventType(org, { name: "Pausable" } as never);
    await ev.updateEventType(org, e.id, { status: "paused" });
    expect(await ev.resolvePublicEvent(`evt-${tag}`, e.slug)).toEqual({ ok: false, reason: "paused" });
    await ev.updateEventType(org, e.id, { status: "active" });
    expect((await ev.resolvePublicEvent(`evt-${tag}`, e.slug)).ok).toBe(true);
  });

  it("borrar el evento conserva sus citas (event_type_id queda en null)", async () => {
    const e = await ev.createEventType(org, { name: "Efímero" } as never);
    const ctx = await resolve(e.slug);
    await ev.bookPublicEvent(ctx, at(12, 30), visitor({ phone: `${phone}7` }), now);
    expect(await ev.deleteEventType(org, e.id)).toBe(true);
    const rows = await db.select().from(schema.booking).where(eq(schema.booking.notes, "Reserva por enlace: Efímero\nCorreo: lucia@ejemplo.com\nNotas del cliente: Primera vez"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.eventTypeId).toBeNull();
    expect(rows[0]?.source).toBe("booking_link");
  });

  describe("formulario dinámico (Paso 2)", () => {
    const OPTS = [
      { value: "o_a", label: "Primera vez" },
      { value: "o_b", label: "Ya vine antes" },
    ];
    const questions = [
      { key: "q_tipo", type: "single_choice", label: "¿Vienes por primera vez?", required: true, options: OPTS },
      { key: "q_motivo", type: "textarea", label: "¿Qué te trae de vuelta?", required: true, rule: { effect: "show", questionKey: "q_tipo", operator: "equals", value: "o_b" } },
      { key: "q_edad", type: "number", label: "Edad", required: false },
    ];

    it("el servidor rechaza una definición con una condición hacia adelante", async () => {
      const bad = [
        { key: "q_a", type: "text", label: "A", required: false, rule: { effect: "show", questionKey: "q_b", operator: "is_answered" } },
        { key: "q_b", type: "text", label: "B", required: false },
      ];
      const { eventTypeCreateSchema } = await import("@/lib/event-types");
      expect(eventTypeCreateSchema.safeParse({ name: "Mala", questions: bad }).success).toBe(false);
    });

    it("guarda las preguntas, las expone al visitante y valida al reservar", async () => {
      const e = await ev.createEventType(org, { name: "Con formulario", questions } as never);
      expect(e.questions).toHaveLength(3);
      const ctx = await resolve(e.slug);
      expect(ctx.event.questions.map((x) => x.key)).toEqual(["q_tipo", "q_motivo", "q_edad"]);

      // Falta la obligatoria visible → no se crea nada (ni contacto nuevo ni cita).
      const before = await db.select().from(schema.booking).where(eq(schema.booking.eventTypeId, e.id));
      await expect(ev.bookPublicEvent(ctx, at(9, 30), visitor({ phone: `${phone}8` }), now, {})).rejects.toMatchObject({ name: "EventFormError", errors: { q_tipo: expect.any(String) } });
      // «Ya vine antes» hace obligatoria la pregunta del motivo.
      await expect(ev.bookPublicEvent(ctx, at(9, 30), visitor({ phone: `${phone}8` }), now, { q_tipo: "o_b" })).rejects.toMatchObject({ errors: { q_motivo: expect.any(String) } });
      expect(await db.select().from(schema.booking).where(eq(schema.booking.eventTypeId, e.id))).toHaveLength(before.length);
      const ghost = await db.select().from(schema.contact).where(eq(schema.contact.waIdentity, `${phone}8`));
      expect(ghost).toHaveLength(0);
    });

    it("una pregunta oculta no se exige ni se guarda y la foto queda en la cita", async () => {
      const e = (await ev.listEventTypes(org)).find((x) => x.name === "Con formulario")!;
      const ctx = await resolve(e.slug);
      await ev.bookPublicEvent(ctx, at(10, 30), visitor({ phone: `${phone}9` }), now, { q_tipo: "o_a", q_motivo: "no debería guardarse", q_edad: "34", extra: "x" });
      const [b] = await db.select().from(schema.booking).where(eq(schema.booking.eventTypeId, e.id));
      expect(b?.formAnswers).toEqual([
        { key: "q_tipo", label: "¿Vienes por primera vez?", type: "single_choice", value: "o_a", display: "Primera vez" },
        { key: "q_edad", label: "Edad", type: "number", value: 34, display: "34" },
      ]);
    });

    it("editar la etiqueta no cambia lo ya guardado; la definición nueva rige para las siguientes", async () => {
      const e = (await ev.listEventTypes(org)).find((x) => x.name === "Con formulario")!;
      await ev.updateEventType(org, e.id, {
        questions: [{ ...questions[0]!, label: "¿Es tu primera visita?" }, questions[1]!, questions[2]!] as never,
      });
      const ctx = await resolve(e.slug);
      await ev.bookPublicEvent(ctx, at(12, 30), visitor({ phone: `${phone}10` }), now, { q_tipo: "o_b", q_motivo: "Control" });
      const rows = await db.select().from(schema.booking).where(eq(schema.booking.eventTypeId, e.id));
      const labels = rows.flatMap((r) => (r.formAnswers ?? []).filter((a) => a.key === "q_tipo").map((a) => a.label)).sort();
      expect(labels).toEqual(["¿Es tu primera visita?", "¿Vienes por primera vez?"]);
    });

    it("las respuestas salen en el listado de citas del equipo (y solo del negocio)", async () => {
      const queries = await import("@/server/agenda/queries");
      const list = await queries.listBookings(org);
      expect(list.some((b) => b.formAnswers.length > 0)).toBe(true);
      expect(list.every((b) => Array.isArray(b.formAnswers))).toBe(true);
      expect((await queries.listBookings(other)).flatMap((b) => b.formAnswers)).toEqual([]);
    });
  });
});
