import { describe, expect, it } from "vitest";
import {
  AUTOMATIZACION_ATRASO_MAX_MS,
  AUTOMATIZACION_ESPERA_MAX_MS,
  AUTOMATIZACION_PASO_MS,
  AUTOMATIZACION_VENTANA_MS,
  decidirEsperaPorAutomatizacion,
  tareaAplicable,
} from "@/lib/agent/prioridad-automatizacion";

const NOW = new Date("2026-12-10T15:00:00Z");
const en = (ms: number) => ({ scheduledFor: new Date(NOW.getTime() + ms) });

describe("tareaAplicable", () => {
  it("cuenta lo que toca ya o dentro de la ventana", () => {
    expect(tareaAplicable(en(0), NOW)).toBe(true);
    expect(tareaAplicable(en(-5_000), NOW)).toBe(true);
    expect(tareaAplicable(en(AUTOMATIZACION_VENTANA_MS), NOW)).toBe(true);
  });

  it("no cuenta recordatorios futuros ni una cola atascada de hace mucho", () => {
    expect(tareaAplicable(en(AUTOMATIZACION_VENTANA_MS + 1), NOW)).toBe(false);
    expect(tareaAplicable(en(-AUTOMATIZACION_ATRASO_MAX_MS - 1), NOW)).toBe(false);
  });
});

describe("decidirEsperaPorAutomatizacion", () => {
  it("sin tareas aplicables el agente no espera nada", () => {
    expect(decidirEsperaPorAutomatizacion({ pendientes: [], now: NOW, esperado: 0 })).toEqual({ esperar: false });
    expect(decidirEsperaPorAutomatizacion({ pendientes: [en(3_600_000)], now: NOW, esperado: 0 })).toEqual({ esperar: false });
  });

  it("con una tarea que toca ya, espera un paso", () => {
    expect(decidirEsperaPorAutomatizacion({ pendientes: [en(0)], now: NOW, esperado: 0 })).toEqual({
      esperar: true,
      enMs: AUTOMATIZACION_PASO_MS,
    });
  });

  it("el último paso no pasa del tope", () => {
    const esperado = AUTOMATIZACION_ESPERA_MAX_MS - 1_000;
    expect(decidirEsperaPorAutomatizacion({ pendientes: [en(0)], now: NOW, esperado })).toEqual({ esperar: true, enMs: 1_000 });
  });

  it("alcanzado el tope el agente habla, aunque la cola siga atascada", () => {
    expect(decidirEsperaPorAutomatizacion({ pendientes: [en(0)], now: NOW, esperado: AUTOMATIZACION_ESPERA_MAX_MS })).toEqual({ esperar: false });
  });
});
