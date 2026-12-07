import { describe, expect, it } from "vitest";
import {
  MAX_REPROGRAMACIONES_AGENTE,
  decidirDuplicado,
  decidirReprogramar,
  ofertaDeOtroObjetivo,
  ofertaSirveParaCita,
  type CitaDelContacto,
} from "@/lib/agent/agenda-guard";
import { OFERTA_VIGENCIA_MS, itemReservable, motivoOfertaVencida } from "@/lib/agent/oferta";
import { AgentAction, agentActionSchema, degradeAction } from "@/server/ai/actions";
import { buildAgentSystemPrompt } from "@/server/ai/prompts";
import { buildFichaCliente } from "@/lib/agent/ficha";
import { BookingError } from "@/server/agenda/service";
import { bookingErrorResponse, bookingErrorStatus } from "@/server/agenda/http";

/**
 * Agenda del agente — las reglas PURAS (sin base): oferta que caduca (D5), duplicados (D2/D6), tope de
 * reprogramaciones (D3), ambigüedad (D6), oferta de otro objetivo (D7) y la superficie del modelo (acciones, prompt,
 * ficha, errores HTTP).
 */

const NOW = new Date("2026-12-06T15:00:00.000Z");
const h = (n: number) => new Date(NOW.getTime() + n * 3_600_000);

const cita = (over: Partial<CitaDelContacto> & { id: string }): CitaDelContacto => ({
  kind: "session",
  status: "agendada",
  isTest: false,
  scheduledAt: h(48),
  ...over,
});

describe("oferta que caduca (D5)", () => {
  const fresca = { startUtc: h(24).toISOString(), offeredAt: h(-1) };

  it("una oferta reciente y a futuro sigue vigente", () => {
    expect(motivoOfertaVencida(fresca, NOW, { minNoticeHours: 2 })).toBeNull();
  });

  it("de más de 24 h guardada: antigua (justo en 24 h todavía vale)", () => {
    expect(OFERTA_VIGENCIA_MS).toBe(24 * 3_600_000);
    expect(motivoOfertaVencida({ ...fresca, offeredAt: h(-24) }, NOW)).toBeNull();
    expect(motivoOfertaVencida({ ...fresca, offeredAt: new Date(NOW.getTime() - OFERTA_VIGENCIA_MS - 1) }, NOW)).toBe("antigua");
  });

  it("horario pasado o dentro del aviso mínimo: fuera", () => {
    expect(motivoOfertaVencida({ startUtc: h(-1).toISOString(), offeredAt: h(-1) }, NOW)).toBe("horario_pasado");
    expect(motivoOfertaVencida({ startUtc: h(1).toISOString(), offeredAt: h(-1) }, NOW, { minNoticeHours: 2 })).toBe("horario_pasado");
    expect(motivoOfertaVencida({ startUtc: h(2).toISOString(), offeredAt: h(-1) }, NOW, { minNoticeHours: 2 })).toBeNull();
  });

  it("un instante ilegible cuenta como vencido", () => {
    expect(motivoOfertaVencida({ startUtc: "no-es-fecha", offeredAt: h(-1) }, NOW)).toBe("horario_pasado");
  });

  it("servicio u oferta ya no reservable: fuera", () => {
    expect(motivoOfertaVencida(fresca, NOW, { itemReservable: false })).toBe("item_no_reservable");
  });

  it("itemReservable: activo, no archivado y no el comodín «Otro»", () => {
    expect(itemReservable({ active: true })).toBe(true);
    expect(itemReservable({ active: false })).toBe(false);
    expect(itemReservable({ active: true, deletedAt: new Date() })).toBe(false);
    expect(itemReservable({ active: true, isOther: true })).toBe(false);
    expect(itemReservable(null)).toBe(false);
  });
});

describe("guard de duplicados (D2/D6)", () => {
  const pedido = h(72).toISOString();

  it("sin citas: libre", () => {
    expect(decidirDuplicado([], pedido, NOW, false)).toEqual({ tipo: "libre" });
  });

  it("una cita vigente a futuro en otro horario: otra_cita (la más próxima)", () => {
    const v = decidirDuplicado([cita({ id: "b_lejos", scheduledAt: h(100) }), cita({ id: "b_cerca", scheduledAt: h(30) })], pedido, NOW, false);
    expect(v).toMatchObject({ tipo: "otra_cita", cita: { id: "b_cerca" } });
  });

  it("el mismo instante: mismo_instante (reintento idempotente)", () => {
    const v = decidirDuplicado([cita({ id: "b1", scheduledAt: new Date(pedido) })], pedido, NOW, false);
    expect(v).toMatchObject({ tipo: "mismo_instante", cita: { id: "b1" } });
  });

  it("no cuentan: canceladas, realizadas, no-show, bloqueos, ya empezadas ni las del otro mundo (isTest)", () => {
    const citas = [
      cita({ id: "c", status: "cancelada" }),
      cita({ id: "r", status: "realizada" }),
      cita({ id: "n", status: "no_show" }),
      cita({ id: "b", kind: "block" }),
      cita({ id: "p", scheduledAt: h(-2) }),
      cita({ id: "t", isTest: true }),
    ];
    expect(decidirDuplicado(citas, pedido, NOW, false)).toEqual({ tipo: "libre" });
    // Y al revés: una conversación de prueba solo choca con citas de prueba.
    expect(decidirDuplicado(citas, pedido, NOW, true)).toMatchObject({ tipo: "otra_cita", cita: { id: "t" } });
  });

  it("una cita que empieza justo ahora todavía cuenta (desde ahora en adelante)", () => {
    expect(decidirDuplicado([cita({ id: "ya", scheduledAt: NOW })], pedido, NOW, false)).toMatchObject({ tipo: "otra_cita" });
  });
});

describe("reprogramar (D3/D6)", () => {
  const con = (id: string, agentReschedules: number, scheduledAt = h(48)) => ({ ...cita({ id, scheduledAt }), agentReschedules });

  it("sin cita vigente: sin_cita", () => {
    expect(decidirReprogramar([], NOW, false)).toEqual({ tipo: "sin_cita" });
    expect(decidirReprogramar([{ ...con("x", 0), status: "cancelada" }], NOW, false)).toEqual({ tipo: "sin_cita" });
  });

  it("dos o más vigentes: ambigua (lo decide una persona)", () => {
    expect(decidirReprogramar([con("a", 0), con("b", 0, h(90))], NOW, false)).toEqual({ tipo: "ambigua" });
  });

  it("una vigente con tope sin agotar: ok", () => {
    expect(MAX_REPROGRAMACIONES_AGENTE).toBe(2);
    expect(decidirReprogramar([con("a", 0)], NOW, false)).toMatchObject({ tipo: "ok", cita: { id: "a" } });
    expect(decidirReprogramar([con("a", 1)], NOW, false)).toMatchObject({ tipo: "ok" });
  });

  it("a la tercera (ya movida 2 veces): limite", () => {
    expect(decidirReprogramar([con("a", 2)], NOW, false)).toMatchObject({ tipo: "limite", cita: { id: "a" } });
    expect(decidirReprogramar([con("a", 5)], NOW, false)).toMatchObject({ tipo: "limite" });
  });

  it("una cita ya pasada sin cerrar no cuenta como la que se mueve", () => {
    expect(decidirReprogramar([con("vieja", 0, h(-3)), con("a", 0)], NOW, false)).toMatchObject({ tipo: "ok", cita: { id: "a" } });
  });
});

describe("la oferta y su objetivo (D7 / reprogramar)", () => {
  it("D7: solo hay conflicto si quien reserva nombró un servicio u oferta y la oferta era de otro", () => {
    expect(ofertaDeOtroObjetivo({ serviceId: "s1" }, {})).toBe(false);
    expect(ofertaDeOtroObjetivo({ serviceId: "s1" }, { serviceId: "s1" })).toBe(false);
    expect(ofertaDeOtroObjetivo({ serviceId: "s1" }, { serviceId: "s2" })).toBe(true);
    expect(ofertaDeOtroObjetivo({ serviceId: "s1" }, { comboId: "c1" })).toBe(true);
    // La oferta sin servicio (franja estándar) no sirve para uno concreto.
    expect(ofertaDeOtroObjetivo(null, { serviceId: "s1" })).toBe(true);
    expect(ofertaDeOtroObjetivo({ comboId: "c1" }, { comboId: "c1" })).toBe(false);
  });

  it("reprogramar: mismo servicio u oferta y, si la oferta guardó duración, la misma", () => {
    const c = { serviceId: "s1", comboId: null, durationMinutes: 30 };
    expect(ofertaSirveParaCita({ serviceId: "s1", durationMinutes: 30 }, c)).toBe(true);
    expect(ofertaSirveParaCita({ serviceId: "s1", durationMinutes: 60 }, c)).toBe(false);
    expect(ofertaSirveParaCita({ serviceId: "s2", durationMinutes: 30 }, c)).toBe(false);
    expect(ofertaSirveParaCita({ serviceId: "s1" }, c)).toBe(true);
    expect(ofertaSirveParaCita(null, c)).toBe(true);
    expect(ofertaSirveParaCita({ comboId: "c1" }, c)).toBe(false);
  });
});

describe("lo que ve y puede decir el modelo", () => {
  it("el esquema acepta reschedule_booking, offer_slots.reschedule y book_slot.itemId", () => {
    expect(AgentAction.safeParse({ action: "reschedule_booking", startUtc: "2026-12-07T15:00:00.000Z" }).success).toBe(true);
    expect(AgentAction.safeParse({ action: "reschedule_booking", startUtc: "" }).success).toBe(false);
    expect(AgentAction.safeParse({ action: "offer_slots", reschedule: true }).success).toBe(true);
    expect(AgentAction.safeParse({ action: "offer_slots", reschedule: "si" }).success).toBe(false);
    expect(AgentAction.safeParse({ action: "book_slot", startUtc: "2026-12-07T15:00:00.000Z", itemId: "s1" }).success).toBe(true);
  });

  it("sin agenda el modelo ni puede nombrar reschedule_booking", () => {
    expect(agentActionSchema(false).safeParse({ action: "reschedule_booking", startUtc: "x" }).success).toBe(false);
    expect(agentActionSchema(true).safeParse({ action: "reschedule_booking", startUtc: "x" }).success).toBe(true);
  });

  it("reschedule_booking degrada a texto (o a nada) como el resto de la agenda", () => {
    expect(degradeAction({ action: "reschedule_booking", startUtc: "x", reply: "Ok" })).toEqual({ action: "reply", text: "Ok" });
    expect(degradeAction({ action: "reschedule_booking", startUtc: "x" })).toEqual({ action: "none" });
  });

  const profile = { name: "Lia", tone: null, instructions: null, escalationRules: null, greeting: null } as never;
  const base = { profile, kb: [], stages: [{ id: "s", name: "Nuevo" }] };

  it("el prompt con agenda enseña a mover la cita y no a cancelarla; sin agenda no dice nada", () => {
    const con = buildAgentSystemPrompt({ ...base, agenda: true } as never);
    expect(con).toMatch(/"action":"reschedule_booking"/);
    expect(con).toMatch(/"reschedule":true/);
    expect(con).toMatch(/NUNCA uses book_slot para mover una cita/);
    expect(con).toMatch(/CANCELAR una cita → handoff/);
    const sin = buildAgentSystemPrompt({ ...base, agenda: false } as never);
    expect(sin).not.toMatch(/reschedule_booking/);
  });

  it("la ficha le dice que mueva la cita (no que haga handoff) y que cancelar es de una persona", () => {
    const f = buildFichaCliente({ citas: { next: { label: "mañana 10:00" }, unresolved: null, lastClosed: null } })!;
    expect(f).toMatch(/No agendes otra encima/);
    expect(f).toMatch(/reschedule:true/);
    expect(f).toMatch(/si pide cancelarla, pásalo con una persona/);
  });
});

describe("errores HTTP de la agenda (cerebro externo)", () => {
  it("already_booked, ambiguous_booking y reschedule_limit son 409", () => {
    expect(bookingErrorStatus("already_booked")).toBe(409);
    expect(bookingErrorStatus("ambiguous_booking")).toBe(409);
    expect(bookingErrorStatus("reschedule_limit")).toBe(409);
  });

  it("already_booked lleva la cita existente como hermano de `error` (aditivo)", async () => {
    const existing = { bookingId: "bk_1", startUtc: "2026-12-08T15:00:00.000Z", label: "mar 8 dic, 10:00" };
    const res = bookingErrorResponse(new BookingError("already_booked", "ya tiene", [], existing));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "already_booked", message: "ya tiene" }, slots: [], existing });
  });

  it("los demás errores no cambian de forma (sin `existing`)", async () => {
    const res = bookingErrorResponse(new BookingError("slot_taken", "ocupado"));
    expect(await res.json()).toEqual({ error: { code: "slot_taken", message: "ocupado" }, slots: [] });
  });
});
