import { describe, expect, it } from "vitest";
import { implicitEventRules } from "@/lib/event-types";
import { bookableSlots, offerCandidates, type AgendaSnapshot } from "@/server/agenda/availability";

/** La Página de negocio usa el mismo motor que el agente y el tablero: respiro real, citas de cualquier origen y reglas de Ajustes → Agenda. */

const t = (iso: string) => Date.parse(iso);
const vacio: AgendaSnapshot = { members: [], sessions: [], blocks: [], providers: null };
// 2026-12-10 es jueves; Lima es UTC-5: 9:00 a. m. = 14:00Z.
const settings = { weeklyHours: { thu: [{ start: "09:00", end: "13:00" }] }, timezone: "America/Lima", bufferMinutes: 5 };
const horasLima = (iso: string[]) => iso.map((x) => `${String(Number(x.slice(11, 13)) - 5).padStart(2, "0")}:${x.slice(14, 16)}`);
const ofrecidas = (snapshot: AgendaSnapshot) =>
  horasLima(
    offerCandidates({ settings, fromISO: "2026-12-10", toISO: "2026-12-10", snapshot, durationMinutes: 30, target: {} }).map((s) => s.startUtc)
  );
// Una cita de 10:00 a 10:30 (hora de Lima), sin importar quién la creó (manual, bot o enlace): es una sesión más.
const cita = { id: "b1", staffId: null, startMs: t("2026-12-10T15:00:00Z"), endMs: t("2026-12-10T15:30:00Z") };

describe("Página de negocio: respiro real con servicio de 30 min + 5 min", () => {
  it("cada hora ofrecida deja los 5 min de respiro tras la cita anterior (10:35, no 10:30)", () => {
    const horas = ofrecidas({ ...vacio, sessions: [cita] });
    expect(horas).toContain("10:35");
    expect(horas).not.toContain("10:30");
    expect(horas).not.toContain("10:00");
    // Y antes de la cita, la última hora que cabe con su respiro termina 5 min antes (9:25 → 9:55 no cabe, 9:00 sí).
    expect(horas).toContain("09:00");
    expect(horas).not.toContain("09:30");
  });

  it("sin citas, las horas se encadenan con la duración + el respiro (9:00, 9:35, 10:10…)", () => {
    expect(ofrecidas(vacio).slice(0, 3)).toEqual(["09:00", "09:35", "10:10"]);
  });

  it("al validar un instante pegado a la cita sin respiro, no hay hueco", () => {
    // `bookableSlots` recibe la cita ya ensanchada con el respiro, como hace `computeAvailability`.
    const padded: AgendaSnapshot = { ...vacio, sessions: [{ ...cita, startMs: cita.startMs - 300_000, endMs: cita.endMs + 300_000 }] };
    const ver = (utc: string) =>
      bookableSlots({
        candidates: [{ startUtc: utc, endUtc: new Date(Date.parse(utc) + 30 * 60_000).toISOString() }],
        open: [{ startMs: t("2026-12-10T14:00:00Z"), endMs: t("2026-12-10T18:00:00Z") }],
        snapshot: padded,
        durationMinutes: 30,
        target: {},
        now: new Date("2026-12-09T12:00:00Z"),
        minNoticeHours: 0,
        timezone: "America/Lima",
      }).length;
    expect(ver("2026-12-10T15:30:00Z")).toBe(0); // 10:30: pegado
    expect(ver("2026-12-10T15:35:00Z")).toBe(1); // 10:35: con su respiro
  });
});

describe("Página de negocio: reglas del evento interno = Ajustes → Agenda", () => {
  it("copia el aviso mínimo y los días reservables del negocio", () => {
    expect(implicitEventRules({ minNoticeHours: 2, maxDaysAhead: 7 })).toMatchObject({ minNoticeMinutes: 120, maxAdvanceDays: 7 });
    expect(implicitEventRules({ minNoticeHours: 0, maxDaysAhead: 60 })).toMatchObject({ minNoticeMinutes: 0, maxAdvanceDays: 60 });
  });
  it("sin respiro, horario ni tope propios (rige el del negocio)", () => {
    expect(implicitEventRules({ minNoticeHours: 1, maxDaysAhead: 30 })).toMatchObject({
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 0,
      dailyBookingLimit: null,
      customHours: null,
    });
  });
});
