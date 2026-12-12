import { describe, expect, it } from "vitest";
import { debeHacerCatchUpAlVolver, debeReconectarPorSilencio, SSE_SILENCIO_MAX_MS } from "@/lib/sse-watchdog";

describe("vigilante del SSE", () => {
  it("reconecta tras más de 60 s sin ninguna actividad", () => {
    expect(debeReconectarPorSilencio(0, SSE_SILENCIO_MAX_MS, false)).toBe(false);
    expect(debeReconectarPorSilencio(0, SSE_SILENCIO_MAX_MS + 1, false)).toBe(true);
  });
  it("un latido reciente (25 s) mantiene la conexión", () => {
    expect(debeReconectarPorSilencio(100_000, 125_000, false)).toBe(false);
  });
  it("con la pestaña oculta no se juzga el silencio (el navegador frena los temporizadores)", () => {
    expect(debeReconectarPorSilencio(0, 10 * 60_000, true)).toBe(false);
  });
  it("catch-up al volver solo si estuvo oculta al menos 5 s", () => {
    expect(debeHacerCatchUpAlVolver(null, 1000)).toBe(false);
    expect(debeHacerCatchUpAlVolver(1000, 3000)).toBe(false);
    expect(debeHacerCatchUpAlVolver(1000, 6000)).toBe(true);
  });
});
