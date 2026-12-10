import { describe, expect, it } from "vitest";
import {
  AUTOMATIZACION_ATRASO_MAX_MS,
  AUTOMATIZACION_ESPERA_MAX_MS,
  AUTOMATIZACION_PASO_MS,
  AUTOMATIZACION_VENTANA_MS,
  RETENCION_MAX_MS,
  RETENCION_PASO_MS,
  decidirEsperaPorAutomatizacion,
  decidirRetencion,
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

  it("una lista mezclada espera si AL MENOS una tarea es de ahora (las futuras y las atascadas no cuentan)", () => {
    const pendientes = [en(3_600_000), en(-AUTOMATIZACION_ATRASO_MAX_MS - 1), en(-2_000)];
    expect(decidirEsperaPorAutomatizacion({ pendientes, now: NOW, esperado: 0 })).toEqual({
      esperar: true,
      enMs: AUTOMATIZACION_PASO_MS,
    });
    expect(
      decidirEsperaPorAutomatizacion({ pendientes: pendientes.slice(0, 2), now: NOW, esperado: 0 })
    ).toEqual({ esperar: false });
  });

  it("una tarea vencida justo en el borde de «atascada» aún cuenta; un segundo más, no", () => {
    expect(decidirEsperaPorAutomatizacion({ pendientes: [en(-AUTOMATIZACION_ATRASO_MAX_MS)], now: NOW, esperado: 0 }).esperar).toBe(true);
    expect(decidirEsperaPorAutomatizacion({ pendientes: [en(-AUTOMATIZACION_ATRASO_MAX_MS - 1_000)], now: NOW, esperado: 0 }).esperar).toBe(false);
  });

  it("una cola que no avanza hace esperar en pasos hasta el tope y ni un ms más, y luego el agente habla", () => {
    let esperado = 0;
    let pasos = 0;
    for (;;) {
      const d = decidirEsperaPorAutomatizacion({ pendientes: [en(0)], now: NOW, esperado });
      if (!d.esperar) break;
      expect(d.enMs).toBeGreaterThan(0);
      expect(d.enMs).toBeLessThanOrEqual(AUTOMATIZACION_PASO_MS);
      esperado += d.enMs;
      pasos += 1;
      expect(pasos).toBeLessThan(1_000); // sin bucle infinito
    }
    expect(esperado).toBe(AUTOMATIZACION_ESPERA_MAX_MS);
  });

  it("cuando el flujo termina (sin tareas) el agente habla aunque le quedara margen", () => {
    expect(decidirEsperaPorAutomatizacion({ pendientes: [], now: NOW, esperado: AUTOMATIZACION_PASO_MS })).toEqual({ esperar: false });
  });

  it("alcanzado el tope el agente habla, aunque la cola siga atascada", () => {
    expect(decidirEsperaPorAutomatizacion({ pendientes: [en(0)], now: NOW, esperado: AUTOMATIZACION_ESPERA_MAX_MS })).toEqual({ esperar: false });
  });
});

describe("decidirRetencion (0117: «el agente espera a que este flujo termine»)", () => {
  const hace = (ms: number) => ({ startedAt: new Date(NOW.getTime() - ms) });

  it("sin ejecuciones en marcha el agente habla", () => {
    expect(decidirRetencion({ corridas: [], now: NOW })).toEqual({ esperar: false });
  });

  it("con una ejecución reciente retiene y pide volver a mirar en un paso corto, marcando que es retención", () => {
    expect(decidirRetencion({ corridas: [hace(1_000)], now: NOW })).toEqual({ esperar: true, enMs: RETENCION_PASO_MS, retencion: true });
  });

  it("retiene más allá del tope de 90 s de las tareas (un flujo con esperas), hasta los 10 minutos", () => {
    expect(RETENCION_MAX_MS).toBeGreaterThan(AUTOMATIZACION_ESPERA_MAX_MS);
    expect(decidirRetencion({ corridas: [hace(5 * 60_000)], now: NOW }).esperar).toBe(true);
  });

  it("pasados los 10 minutos deja de retener: un flujo colgado no deja al cliente sin respuesta", () => {
    expect(decidirRetencion({ corridas: [hace(RETENCION_MAX_MS)], now: NOW })).toEqual({ esperar: false });
    expect(decidirRetencion({ corridas: [hace(RETENCION_MAX_MS + 1)], now: NOW })).toEqual({ esperar: false });
    expect(decidirRetencion({ corridas: [hace(RETENCION_MAX_MS - 1)], now: NOW }).esperar).toBe(true);
  });

  it("basta una ejecución vigente aunque otra ya esté vencida", () => {
    expect(decidirRetencion({ corridas: [hace(RETENCION_MAX_MS * 2), hace(2_000)], now: NOW }).esperar).toBe(true);
  });
});
