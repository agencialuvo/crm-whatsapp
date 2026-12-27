import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 015 — La carrera del hueco (FR-006).
 *
 * Dos confirmaciones simultáneas del mismo instante pasan las dos la
 * re-validación —entre leer y escribir cabe la otra— y es la BASE quien las
 * separa, con el índice único parcial. Lo que se fija aquí es la traducción de
 * ese choque: `23505` ⇒ `slot_taken` CON alternativas frescas, y jamás una
 * cita creada.
 *
 * La carrera de verdad, con dos peticiones concurrentes contra la app viva, la
 * corre el arnés E2E: esto asegura que cuando ocurra, la respuesta sea útil.
 */

const settings = {
  weeklyHours: { wed: [{ start: "09:00", end: "18:00" }] },
  slotMinutes: 30,
  bufferMinutes: 0,
  minNoticeHours: 0,
  maxDaysAhead: 7,
  timezone: "America/Mexico_City",
  connector: "enlace-fijo" as const,
  meetingLink: "https://meet.ejemplo.com/sala",
};

const SLOT = "2026-08-05T15:00:00.000Z";

const ALTERNATIVES = [
  { startUtc: "2026-08-05T15:30:00.000Z", endUtc: "…", label: "mié 5 ago, 09:30" },
  { startUtc: "2026-08-05T16:00:00.000Z", endUtc: "…", label: "mié 5 ago, 10:00" },
];

const replaceOffers = vi.fn(async () => {});
const clearOffers = vi.fn(async () => {});
const moveLeadToStage = vi.fn(async () => ({ ok: true as const }));
const createMeeting = vi.fn(async () => ({
  externalId: null,
  joinUrl: settings.meetingLink,
}));

vi.mock("@/server/agenda/settings", () => ({
  getSettings: async () => settings,
}));

vi.mock("@/server/agenda/availability", () => ({
  // El hueco se ve libre al re-validar: la otra confirmación aún no escribía.
  // Sin equipo: `staffIds` vacío, la cita queda sin profesional (como siempre).
  findSlot: async () => ({ startUtc: SLOT, endUtc: "…", label: "mié 5 ago, 09:00", staffIds: [...slotStaff] }),
  computeAvailability: async () => ALTERNATIVES,
}));

vi.mock("@/server/agenda/offers", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/agenda/offers")>();
  return {
    ...original,
    getOffers: async () => [{ startUtc: SLOT, label: "mié 5 ago, 09:00" }],
    replaceOffers,
    clearOffers,
  };
});

vi.mock("@/server/agenda/connectors", () => ({
  bindConnector: async () => ({
    id: "enlace-fijo",
    createMeeting,
    updateMeeting: async () => {},
    deleteMeeting: async () => {},
    testConnection: async () => ({ ok: true }),
  }),
  markConnectorAuthError: async () => {},
}));

vi.mock("@/server/leads/stage-history", () => ({ moveLeadToStage }));
// D6 — la consulta de citas vigentes del contacto no es lo que se prueba aquí (y la cola de selects es posicional).
vi.mock("@/server/agenda/citas-contacto", () => ({ citasDelContacto: async () => [] }));
// Paso 4: soltar las retenciones de pago vencidas toca tablas que este mock de la base no modela, y no es lo que se prueba.
vi.mock("@/server/agenda/payment-holds", () => ({ releaseExpiredHolds: async () => [] }));
vi.mock("@/server/events/bus", () => ({ publish: () => {} }));

/** Cola de resultados para cada `select(...).limit(n)` en orden de llamada. */
const selectRows: unknown[][] = [];
/** Si tiene algo, el INSERT lo lanza en vez de insertar. */
let insertThrows: unknown = null;
/** Si tiene algo, solo los PRIMEROS intentos de INSERT lo lanzan (uno por elemento). */
const insertThrowsOnce: unknown[] = [];
/** Quiénes están libres según `findSlot`, en el orden en que se intentan (vacío = sin equipo). */
let slotStaff: string[] = [];
const inserted: unknown[] = [];

function chain(rows: unknown[]) {
  const c: Record<string, unknown> = {};
  for (const m of ["from", "where", "orderBy", "leftJoin", "innerJoin"]) {
    c[m] = () => c;
  }
  c.limit = () => Promise.resolve(rows);
  return c;
}

/**
 * La reserva corre dentro de una transacción con el candado de la agenda (`pg_advisory_xact_lock`) y cada
 * intento de INSERT en un savepoint: aquí la transacción es la misma base simulada y el candado no hace nada.
 */
function withTx<T extends object>(db: T): T {
  const o = db as Record<string, unknown>;
  o.transaction = async (fn: (tx: unknown) => unknown) => fn(o);
  o.execute = async () => ({ rows: [] });
  return db;
}

vi.mock("@/lib/db", () => ({
  getDb: () => withTx({
    select: () => chain(selectRows.shift() ?? []),
    insert: () => ({
      values: (v: unknown) => ({
        returning: () => {
          if (insertThrows) return Promise.reject(insertThrows);
          if (insertThrowsOnce.length > 0) return Promise.reject(insertThrowsOnce.shift());
          inserted.push(v);
          return Promise.resolve([
            {
              ...(v as object),
              scheduledAt: new Date(SLOT),
              meetingLink: null,
              linkPending: false,
              isTest: false,
              externalRef: null,
            },
          ]);
        },
      }),
    }),
    update: () => ({
      set: (v: unknown) => ({
        where: () => ({
          returning: () =>
            Promise.resolve([
              {
                id: "bk_1",
                organizationId: "org_1",
                scheduledAt: new Date(SLOT),
                durationMinutes: 30,
                isTest: false,
                connector: "enlace-fijo",
                notes: null,
                contactId: "ct_1",
                ...(v as object),
              },
            ]),
        }),
      }),
    }),
  }),
  schema: {
    booking: {},
    conversation: { organizationId: "organizationId", id: "id" },
    contact: { organizationId: "organizationId", id: "id", name: "name" },
    lead: { organizationId: "organizationId", contactId: "contactId" },
    pipelineStage: { organizationId: "organizationId" },
    offeredSlot: {},
  },
}));

function primeLookups() {
  // 1) la conversación, 2) el nombre del contacto, 3) el lead
  selectRows.push([{ contactId: "ct_1", isTest: false }]);
  selectRows.push([{ name: "Ana" }]);
  selectRows.push([{ id: "ld_1" }]);
}

describe("la carrera del hueco", () => {
  beforeEach(() => {
    selectRows.length = 0;
    inserted.length = 0;
    insertThrows = null;
    insertThrowsOnce.length = 0;
    slotStaff = [];
    replaceOffers.mockClear();
    clearOffers.mockClear();
  });

  it("un 23505 se traduce a slot_taken con alternativas frescas, sin crear la cita", async () => {
    const { createSessionBooking, BookingError } = await import(
      "@/server/agenda/service"
    );
    primeLookups();
    insertThrows = { code: "23505" };

    const promise = createSessionBooking({
      organizationId: "org_1",
      conversationId: "cv_1",
      startUtc: SLOT,
      source: "ai",
      requireOffer: true,
    });

    await expect(promise).rejects.toBeInstanceOf(BookingError);
    await promise.catch((err) => {
      expect(err.code).toBe("slot_taken");
      // Con alternativas concretas: sin ellas, la conversación se queda sin
      // salida y el cliente sin cita.
      expect(err.slots).toHaveLength(2);
      expect(err.slots[0].label).toBe("mié 5 ago, 09:30");
    });

    // Y quedan REGISTRADAS como la nueva oferta: el cliente puede aceptar una
    // de inmediato y la validación seguirá siendo válida.
    expect(replaceOffers).toHaveBeenCalledOnce();
    expect(inserted).toHaveLength(0);
  });

  it("el 23505 también se reconoce cuando el driver lo envuelve en `cause`", async () => {
    const { createSessionBooking } = await import("@/server/agenda/service");
    primeLookups();
    insertThrows = Object.assign(new Error("insert falló"), {
      cause: { code: "23505" },
    });

    await expect(
      createSessionBooking({
        organizationId: "org_1",
        conversationId: "cv_1",
        startUtc: SLOT,
        source: "ai",
        requireOffer: true,
      })
    ).rejects.toMatchObject({ code: "slot_taken" });
  });

  it("un error que NO es la carrera se propaga tal cual, sin disfrazarse de slot_taken", async () => {
    const { createSessionBooking } = await import("@/server/agenda/service");
    primeLookups();
    insertThrows = { code: "23503", message: "foreign key" };

    await expect(
      createSessionBooking({
        organizationId: "org_1",
        conversationId: "cv_1",
        startUtc: SLOT,
        source: "ai",
        requireOffer: true,
      })
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("con equipo, un 23505 con quien estaba libre se reintenta con el SIGUIENTE libre, sin alternativas", async () => {
    const { createSessionBooking } = await import("@/server/agenda/service");
    primeLookups();
    slotStaff = ["stf_ana", "stf_beto"];
    // Alguien que no pasa por el candado (asignar a mano) tomó a Ana en ese instante.
    insertThrowsOnce.push({ code: "23505" });

    await createSessionBooking({
      organizationId: "org_1",
      conversationId: "cv_1",
      startUtc: SLOT,
      source: "ai",
      requireOffer: true,
    });
    // La única fila que llegó a guardarse es la de Beto (la de Ana la rechazó la base).
    expect(inserted).toHaveLength(1);
    expect((inserted[0] as { staffId: string }).staffId).toBe("stf_beto");
    expect(replaceOffers).not.toHaveBeenCalled();
  });

  it("si TODOS los libres chocan, slot_taken con alternativas y sin cita", async () => {
    const { createSessionBooking } = await import("@/server/agenda/service");
    primeLookups();
    slotStaff = ["stf_ana", "stf_beto"];
    insertThrowsOnce.push({ code: "23505" }, { code: "23505" });

    await expect(
      createSessionBooking({
        organizationId: "org_1",
        conversationId: "cv_1",
        startUtc: SLOT,
        source: "ai",
        requireOffer: true,
      })
    ).rejects.toMatchObject({ code: "slot_taken", slots: [{ label: "mié 5 ago, 09:30" }, { label: "mié 5 ago, 10:00" }] });
    expect(inserted).toHaveLength(0);
  });

  it("un instante que nunca se ofreció se rechaza ANTES de tocar la base", async () => {
    const { createSessionBooking } = await import("@/server/agenda/service");
    primeLookups();

    const promise = createSessionBooking({
      organizationId: "org_1",
      conversationId: "cv_1",
      // Libre y válido, pero jamás ofrecido en esta conversación.
      startUtc: "2026-08-05T20:00:00.000Z",
      source: "ai",
      requireOffer: true,
    });

    await expect(promise).rejects.toMatchObject({ code: "slot_not_offered" });
    await promise.catch((err) => {
      // Se devuelve lo que SÍ se ofreció, para que se re-ofrezca en vez de
      // inventar.
      expect(err.slots[0].startUtc).toBe(SLOT);
    });
    expect(inserted).toHaveLength(0);
  });
});
