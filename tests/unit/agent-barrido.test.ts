import { describe, expect, it } from "vitest";
import {
  antiguedadMinimaMs,
  BARRIDO_ANTIGUEDAD_MAX_MS,
  BARRIDO_MARGEN_VENTANA_MS,
  BARRIDO_MAX_INTENTOS,
  motivoNoPendiente,
  superaTopeHorario,
} from "@/lib/agent/barrido";

const NOW = new Date("2026-12-07T15:00:00Z");
const hace = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;
const base = {
  isTest: false,
  aiEnabled: true,
  handoffAt: null as Date | null,
  lastInboundAt: hace(10 * MIN) as Date | null,
  lastInboundId: "m1" as string | null,
  attendedInboundId: null as string | null,
  windowMs: 24 * 60 * MIN,
  coalesceMs: 6000,
  now: NOW,
  turnoEnCurso: false,
  intentos: 0,
};

describe("A5 — motivoNoPendiente", () => {
  it("un entrante de hace 10 min sin atender es pendiente", () => {
    expect(motivoNoPendiente(base)).toBeNull();
  });

  it.each([
    [{ isTest: true }, "prueba"],
    [{ aiEnabled: false }, "ia_apagada"],
    [{ handoffAt: hace(MIN) }, "traspasada"],
    [{ lastInboundAt: null }, "sin_entrante"],
    [{ lastInboundId: null }, "sin_entrante"],
    [{ attendedInboundId: "m1" }, "ya_atendido"],
    [{ turnoEnCurso: true }, "turno_en_curso"],
    [{ intentos: BARRIDO_MAX_INTENTOS }, "demasiados_intentos"],
  ])("%j → %s", (cambio, motivo) => {
    expect(motivoNoPendiente({ ...base, ...cambio })).toBe(motivo);
  });

  it("un entrante ya atendido NO bloquea uno nuevo", () => {
    expect(motivoNoPendiente({ ...base, attendedInboundId: "m0" })).toBeNull();
  });

  it("antigüedad mínima: max(agrupado, 60 s) + 120 s", () => {
    expect(antiguedadMinimaMs(6000)).toBe(180_000);
    expect(antiguedadMinimaMs(20_000)).toBe(180_000);
    expect(antiguedadMinimaMs(90_000)).toBe(210_000);
    expect(motivoNoPendiente({ ...base, lastInboundAt: hace(179_000) })).toBe("muy_reciente");
    expect(motivoNoPendiente({ ...base, lastInboundAt: hace(181_000) })).toBeNull();
  });

  it("D2/D3: más viejo de 2 h no se rescata", () => {
    expect(motivoNoPendiente({ ...base, lastInboundAt: hace(BARRIDO_ANTIGUEDAD_MAX_MS - MIN) })).toBeNull();
    expect(motivoNoPendiente({ ...base, lastInboundAt: hace(BARRIDO_ANTIGUEDAD_MAX_MS + MIN) })).toBe("muy_viejo");
  });

  it("ventana de servicio corta: no se arranca un turno que la cruzaría", () => {
    const windowMs = 30 * MIN;
    expect(motivoNoPendiente({ ...base, windowMs, lastInboundAt: hace(windowMs - BARRIDO_MARGEN_VENTANA_MS - MIN) })).toBeNull();
    expect(motivoNoPendiente({ ...base, windowMs, lastInboundAt: hace(windowMs - BARRIDO_MARGEN_VENTANA_MS + MIN) })).toBe(
      "ventana_cerrada"
    );
  });

  it("un canal sin ventana (Infinity) nunca la cierra", () => {
    expect(motivoNoPendiente({ ...base, windowMs: Number.POSITIVE_INFINITY })).toBeNull();
  });
});

describe("D5 — tope de mensajes por hora", () => {
  it("0 o negativo = sin tope", () => {
    expect(superaTopeHorario(10_000, 0)).toBe(false);
    expect(superaTopeHorario(10_000, -1)).toBe(false);
  });
  it("se supera al llegar al tope", () => {
    expect(superaTopeHorario(29, 30)).toBe(false);
    expect(superaTopeHorario(30, 30)).toBe(true);
  });
});
