import { describe, expect, it, vi } from "vitest";
import { autoNotFiredCopy, REPURCHASE_SETTINGS_DEFAULTS } from "@/lib/salon/repurchase-reminder";
import { AutomationError } from "@/server/automation/http";
import { runAutoRepurchase, type AutoDeps, type ReminderLaunchResult } from "@/server/business/repurchase-reminders";

/** Robustez del recordatorio automático diario: el día se reclama, pero NO se pierde si no se pudo encolar nada. */

const NOW = new Date("2026-06-20T16:00:00Z"); // 11:00 en Lima, pasada la hora de envío (10)
const TODAY = "2026-06-20";

const lanzado = (over: Partial<ReminderLaunchResult> = {}): ReminderLaunchResult => ({
  flowId: "fl_1",
  attempted: 2,
  enqueued: 2,
  skipped: [],
  remaining: 0,
  ...over,
});

function armar(over: { settings?: Record<string, unknown>; launch?: AutoDeps["launch"]; claim?: boolean; plan?: boolean } = {}) {
  const claimDay = vi.fn(async () => over.claim ?? true);
  const releaseDay = vi.fn(async () => undefined);
  const alert = vi.fn(async () => true);
  const launch = vi.fn(over.launch ?? (async () => lanzado()));
  const auto: AutoDeps = {
    getSettings: async () => ({ ...REPURCHASE_SETTINGS_DEFAULTS, autoEnabled: true, flowId: "fl_1", lastAutoRunOn: "2026-06-19", ...over.settings }),
    timezone: async () => "America/Lima",
    claimDay: claimDay as unknown as AutoDeps["claimDay"],
    releaseDay: releaseDay as unknown as AutoDeps["releaseDay"],
    launch: launch as unknown as AutoDeps["launch"],
    alert: alert as unknown as AutoDeps["alert"],
    planAllows: async () => over.plan ?? true,
  };
  return { auto, claimDay, releaseDay, alert, launch };
}
const correr = (a: ReturnType<typeof armar>) => runAutoRepurchase("org_1", NOW, undefined, a.auto);

describe("runAutoRepurchase — frenos previos", () => {
  it("apagado, sin flujo o antes de la hora: no reclama el día ni lanza", async () => {
    for (const [settings, status] of [
      [{ autoEnabled: false }, "off"],
      [{ flowId: null }, "no_flow"],
      [{ sendHour: 23 }, "before_hour"],
    ] as const) {
      const a = armar({ settings });
      expect((await correr(a)).status).toBe(status);
      expect(a.claimDay).not.toHaveBeenCalled();
      expect(a.launch).not.toHaveBeenCalled();
    }
  });

  it("si otro barrido ya reclamó el día: no lanza otra vez", async () => {
    const a = armar({ claim: false });
    expect((await correr(a)).status).toBe("already_ran");
    expect(a.launch).not.toHaveBeenCalled();
    expect(a.releaseDay).not.toHaveBeenCalled();
  });
});

describe("runAutoRepurchase — plan del negocio", () => {
  it("un plan sin «finances» no envía, ni consume el día, ni avisa", async () => {
    const a = armar({ plan: false });
    expect(await correr(a)).toEqual({ status: "no_plan" });
    expect(a.claimDay).not.toHaveBeenCalled();
    expect(a.launch).not.toHaveBeenCalled();
    expect(a.alert).not.toHaveBeenCalled();
  });
});

describe("runAutoRepurchase — el día no se pierde", () => {
  it("encola: el día queda consumido (una pasada por día) y no avisa", async () => {
    const a = armar();
    expect(await correr(a)).toEqual({ status: "launched", enqueued: 2, errors: 0 });
    expect(a.claimDay).toHaveBeenCalledWith("org_1", TODAY);
    expect(a.releaseDay).not.toHaveBeenCalled();
    expect(a.alert).not.toHaveBeenCalled();
  });

  it("nadie que recordar (0 encolados, sin errores): el día queda consumido, no es un fallo", async () => {
    const a = armar({ launch: async () => lanzado({ attempted: 0, enqueued: 0 }) });
    expect(await correr(a)).toEqual({ status: "launched", enqueued: 0, errors: 0 });
    expect(a.releaseDay).not.toHaveBeenCalled();
  });

  it("todos los intentos fallaron (0 encolados, con errores): libera el día para reintentar", async () => {
    const a = armar({
      launch: async () => lanzado({ enqueued: 0, skipped: [{ contactId: "c1", reason: "error" }, { contactId: "c2", reason: "error" }] }),
    });
    expect(await correr(a)).toEqual({ status: "launched", enqueued: 0, errors: 2, retry: true });
    expect(a.releaseDay).toHaveBeenCalledWith("org_1", TODAY, "2026-06-19"); // devuelve el valor ANTERIOR
  });

  it("un fallo parcial (algunos encolados) NO libera: reintentar no repite a quien ya salió", async () => {
    const a = armar({ launch: async () => lanzado({ enqueued: 1, skipped: [{ contactId: "c2", reason: "error" }] }) });
    expect(await correr(a)).toEqual({ status: "launched", enqueued: 1, errors: 1 });
    expect(a.releaseDay).not.toHaveBeenCalled();
  });

  it.each([
    ["flow_inactive", 409],
    ["not_found", 404],
    ["not_manual_flow", 422],
    ["missing_variable", 422],
  ] as const)("flujo con problema (%s): libera el día, avisa en la campanita y devuelve not_fired", async (code, status) => {
    const a = armar({
      launch: async () => {
        throw new AutomationError(code, status, "x");
      },
    });
    expect(await correr(a)).toEqual({ status: "not_fired", reason: code });
    expect(a.releaseDay).toHaveBeenCalledWith("org_1", TODAY, "2026-06-19");
    expect(a.alert).toHaveBeenCalledWith("org_1", "fl_1", code, TODAY);
  });

  it("un error inesperado (base caída…) también libera el día antes de propagarse", async () => {
    const a = armar({
      launch: async () => {
        throw new Error("connection terminated");
      },
    });
    await expect(correr(a)).rejects.toThrow("connection terminated");
    expect(a.releaseDay).toHaveBeenCalledWith("org_1", TODAY, "2026-06-19");
    expect(a.alert).not.toHaveBeenCalled();
  });

  it("la primera vez (sin día anterior) lo libera a null", async () => {
    const a = armar({
      settings: { lastAutoRunOn: null },
      launch: async () => {
        throw new AutomationError("flow_inactive", 409, "x");
      },
    });
    await correr(a);
    expect(a.releaseDay).toHaveBeenCalledWith("org_1", TODAY, null);
  });

  it("tras liberar, la siguiente pasada del mismo día vuelve a intentar y, si sale, consume el día", async () => {
    let falla = true;
    const a = armar({
      launch: async () => {
        if (falla) throw new AutomationError("flow_inactive", 409, "x");
        return lanzado();
      },
    });
    expect((await correr(a)).status).toBe("not_fired");
    falla = false; // el dueño enciende el flujo
    expect(await correr(a)).toEqual({ status: "launched", enqueued: 2, errors: 0 });
    expect(a.claimDay).toHaveBeenCalledTimes(2);
    expect(a.releaseDay).toHaveBeenCalledTimes(1);
  });
});

describe("autoNotFiredCopy", () => {
  it("dice qué hacer según el motivo, sin datos de clientes", () => {
    expect(autoNotFiredCopy("flow_inactive").message).toMatch(/apagado/);
    expect(autoNotFiredCopy("not_found").message).toMatch(/ya no existe/);
    expect(autoNotFiredCopy("not_manual_flow").message).toMatch(/Manual/);
    expect(autoNotFiredCopy("missing_variable").message).toMatch(/valor vacío/);
    for (const c of ["flow_inactive", "not_found", "not_manual_flow", "x"]) expect(autoNotFiredCopy(c).title).toMatch(/no salió/);
  });
});
