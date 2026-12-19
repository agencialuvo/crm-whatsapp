import { describe, expect, it, vi } from "vitest";
import { analyzeSendPlan, openingSendProblem, type PlanEdge, type PlanStep } from "@/lib/automation-reach";
import {
  autoNotFiredCopy,
  decideReminder,
  decideReminderOutcome,
  REMINDER_AUTO_MAX_ATTEMPTS,
  REMINDER_SETTLE_GRACE_MS,
  repurchaseDedupeKey,
  REPURCHASE_SETTINGS_DEFAULTS,
  type PreviousReminder,
  type ReminderRunEvidence,
} from "@/lib/salon/repurchase-reminder";
import { reconcileRepurchaseReminders, type ReconcileDeps, type ReconcileRow } from "@/server/business/repurchase-reconcile";
import {
  launchRepurchaseReminders,
  remindContact,
  saveRepurchaseSettings,
  type ReminderCandidate,
  type ReminderDeps,
  type SaveSettingsDeps,
} from "@/server/business/repurchase-reminders";

/** Recompra: lo que no salió no bloquea, y el flujo debe abrir con una plantilla aprobada. */

const OLD = REMINDER_SETTLE_GRACE_MS + 1;
const run = (status: ReminderRunEvidence["status"], sends: (string | null)[] = []): ReminderRunEvidence => ({ status, sends });

describe("decideReminderOutcome", () => {
  it("terminó sin mandar nada (ventana, plantilla, tope, monedas o baja) → failed", () => {
    for (const status of ["failed", "cancelled", "completed"] as const) {
      expect(decideReminderOutcome({ run: run(status), ageMs: OLD })).toBe("failed");
    }
  });
  it("sigue en vuelo (espera o reintento) → queued", () => {
    expect(decideReminderOutcome({ run: run("running"), ageMs: OLD })).toBe("queued");
    expect(decideReminderOutcome({ run: run("waiting"), ageMs: OLD })).toBe("queued");
  });
  it("salió un mensaje → sent, aunque el flujo falle después", () => {
    expect(decideReminderOutcome({ run: run("failed", ["delivered"]), ageMs: OLD })).toBe("sent");
    expect(decideReminderOutcome({ run: run("completed", [null]), ageMs: 0 })).toBe("sent");
  });
  it("WhatsApp rechazó la entrega → failed", () => {
    expect(decideReminderOutcome({ run: run("completed", ["failed"]), ageMs: OLD })).toBe("failed");
  });
  it("sin ejecución: se da margen al encolado y luego es failed", () => {
    expect(decideReminderOutcome({ run: null, ageMs: 1000 })).toBe("queued");
    expect(decideReminderOutcome({ run: null, ageMs: OLD })).toBe("failed");
  });
});

describe("un envío fallido no bloquea", () => {
  const ask = (previous: PreviousReminder[], mode: "manual" | "auto" = "manual") =>
    decideReminder({ status: "due", mode, includeSoon: false, optedOut: false, reachable: true, viaEngine: true, lastVisit: "2026-06-08", today: "2026-06-20", cooldownDays: 14, previous });
  const failed = (day: string, attempts = 1): PreviousReminder => ({ day, lastVisit: "2026-06-08", failed: true, attempts });

  it("el botón puede reintentar en el acto, sin enfriamiento", () => {
    expect(ask([failed("2026-06-20", 9)])).toEqual({ send: true });
  });
  it("el automático reintenta otro día, no el mismo, y deja de insistir", () => {
    expect(ask([failed("2026-06-19")], "auto")).toEqual({ send: true });
    expect(ask([failed("2026-06-20")], "auto")).toEqual({ send: false, reason: "send_failed" });
    expect(ask([failed("2026-06-01", REMINDER_AUTO_MAX_ATTEMPTS)], "auto")).toEqual({ send: false, reason: "send_failed" });
  });
  it("cada reintento lleva su propia llave de ejecución", () => {
    expect(repurchaseDedupeKey("2026-06-08", 1)).toBe("repurchase:2026-06-08");
    expect(repurchaseDedupeKey("2026-06-08", 2)).toBe("repurchase:2026-06-08:2");
  });
});

describe("reconcileRepurchaseReminders", () => {
  const NOW = new Date("2026-06-20T16:00:00Z");
  const row = (id: string, over: Partial<ReconcileRow> = {}): ReconcileRow => ({
    id, contactId: id, lastVisit: "2026-06-08", flowId: "f1", outcome: "queued", createdAt: new Date(NOW.getTime() - 3_600_000), ...over,
  });
  function deps(rows: ReconcileRow[], evidence: Record<string, ReminderRunEvidence>) {
    const marks: [string, string][] = [];
    const d: ReconcileDeps = {
      pending: async () => rows,
      evidence: async () => new Map(Object.entries(evidence)),
      mark: async (_o, id, _from, to) => (marks.push([id, to]), true),
      alertDelivery: vi.fn(async () => undefined),
    };
    return { d, marks };
  }

  it("marca lo que no salió y lo que salió, y avisa solo del rechazo de entrega", async () => {
    const f = deps(
      [row("ventana"), row("ok"), row("rechazado", { outcome: "sent" }), row("vuelo"), row("sinflujo", { flowId: null })],
      { ventana: run("failed"), ok: run("completed", ["sent"]), rechazado: run("completed", ["failed"]), vuelo: run("waiting") }
    );
    expect(await reconcileRepurchaseReminders("o1", NOW, f.d)).toEqual({ sent: 1, failed: 2 });
    expect(f.marks).toEqual([["ventana", "failed"], ["ok", "sent"], ["rechazado", "failed"]]);
    expect(f.d.alertDelivery).toHaveBeenCalledWith("o1", 1, NOW);
  });
  it("un fallo al revisar no tumba el Panel", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const f = deps([], {});
    f.d.pending = async () => {
      throw new Error("sin base");
    };
    expect(await reconcileRepurchaseReminders("o1", NOW, f.d)).toEqual({ sent: 0, failed: 0 });
  });
});

/* ------------------------------ plantilla aprobada ------------------------------ */

const tpl = (id: string, templateId = "ok"): PlanStep => ({ id, stepType: "send_whatsapp", config: { templateId } });
const text = (id: string): PlanStep => ({ id, stepType: "send_whatsapp", config: { content: "Hola" } });
const edge = (sourceStepId: string, targetStepId: string, sourceHandle = "default"): PlanEdge => ({ sourceStepId, targetStepId, sourceHandle });
const plan = (steps: PlanStep[], edges: PlanEdge[] = []) => analyzeSendPlan(steps, edges, steps[0]?.id ?? null, (id) => id === "ok");

describe("openingSendProblem", () => {
  it("plantilla aprobada primero (con texto libre después) está bien", () => {
    expect(openingSendProblem(plan([tpl("a"), text("b")], [edge("a", "b")]))).toBeNull();
  });
  it("texto libre, adjunto, plantilla sin aprobar o ningún envío no sirven", () => {
    expect(openingSendProblem(plan([text("a")]))).toMatch(/plantilla aprobada/);
    expect(openingSendProblem(plan([{ id: "a", stepType: "send_media", config: {} }]))).toMatch(/plantilla aprobada/);
    expect(openingSendProblem(plan([tpl("a", "pendiente")]))).toMatch(/plantilla aprobada/);
    expect(openingSendProblem(plan([]))).toMatch(/no envía/);
  });
  it("revisa todas las ramas de una condición", () => {
    const cond: PlanStep = { id: "c", stepType: "condition", config: {} };
    const p = plan([cond, tpl("si"), text("no")], [edge("c", "si", "true"), edge("c", "no", "false")]);
    expect(openingSendProblem(p)).toMatch(/plantilla aprobada/);
  });
});

describe("la plantilla se exige al elegir el flujo y antes de lanzar", () => {
  const bad = async () => plan([text("a")]);
  const settings = { ...REPURCHASE_SETTINGS_DEFAULTS, flowId: "f1" };
  const saveDeps = (currentFlow: string | null): SaveSettingsDeps => ({
    loadFlow: async () => ({ triggerType: "manual" }),
    current: async () => ({ ...REPURCHASE_SETTINGS_DEFAULTS, flowId: currentFlow }),
    sendPlan: bad,
    persist: vi.fn(async () => undefined),
  });

  it("elegir un flujo sin plantilla → 422 y no guarda", async () => {
    const d = saveDeps(null);
    await expect(saveRepurchaseSettings("o1", settings, d)).rejects.toMatchObject({ code: "template_required", status: 422 });
    expect(d.persist).not.toHaveBeenCalled();
  });
  it("encender el automático con ese flujo también se rechaza; apagarlo siempre se puede", async () => {
    await expect(saveRepurchaseSettings("o1", { ...settings, autoEnabled: true }, saveDeps("f1"))).rejects.toMatchObject({ code: "template_required" });
    const d = saveDeps("f1");
    await saveRepurchaseSettings("o1", settings, d);
    expect(d.persist).toHaveBeenCalled();
  });
  it("el lanzamiento (botón y automático) no reclama ni encola", async () => {
    const d: ReminderDeps = {
      loadFlow: async (_o, id) => ({ id, triggerType: "manual", active: true }),
      audience: vi.fn(),
      sendPlan: bad,
      claim: vi.fn(),
      release: vi.fn(),
      enqueue: vi.fn(),
      now: () => new Date(),
    };
    for (const source of ["manual", "auto"] as const) {
      await expect(launchRepurchaseReminders({ organizationId: "o1", flowId: "f1", triggeredBy: null, source }, d)).rejects.toMatchObject({ code: "template_required" });
    }
    expect(d.claim).not.toHaveBeenCalled();
    expect(d.enqueue).not.toHaveBeenCalled();
    expect(autoNotFiredCopy("template_required").message).toMatch(/plantilla aprobada/);
  });
});

/* ------------------------------ clientes sin chat ------------------------------ */

describe("clientes sin chat de WhatsApp con un flujo elegido", () => {
  const ask = (over: { canOpenChat?: boolean; flowOpensChat?: boolean; mode?: "manual" | "auto" }) =>
    decideReminder({ status: "due", mode: "manual", includeSoon: false, optedOut: false, reachable: false, viaEngine: true, lastVisit: "2026-06-08", today: "2026-06-20", cooldownDays: 14, previous: [], ...over });

  it("se le abre el chat si tiene número y el flujo solo envía plantillas", () => {
    expect(ask({ canOpenChat: true, flowOpensChat: true })).toEqual({ send: true });
    expect(ask({ canOpenChat: true, flowOpensChat: false })).toEqual({ send: false, reason: "no_chat" });
    expect(ask({ canOpenChat: false, flowOpensChat: true })).toEqual({ send: false, reason: "no_phone" });
  });

  const candidate = (id: string, over: Partial<ReminderCandidate> = {}): ReminderCandidate => ({
    id, name: "Ana Pérez", phone: "51999000111", status: "due", daysSince: 12, cycleDays: 10, cycleSource: "own",
    lastVisit: "2026-06-08", optedOut: false, reachable: false, canOpenChat: true, previous: [], ...over,
  });
  const deps = (clients: ReminderCandidate[], steps: PlanStep[], edges: PlanEdge[] = []) =>
    ({
      loadFlow: async (_o: string, id: string) => ({ id, triggerType: "manual", active: true }),
      audience: async () => ({ today: "2026-06-20", cooldownDays: 14, includeSoon: false, clients }),
      sendPlan: async () => plan(steps, edges),
      claim: vi.fn(async () => true),
      release: vi.fn(async () => undefined),
      enqueue: vi.fn(async () => true),
      now: () => new Date("2026-06-20T15:00:00Z"),
    }) satisfies ReminderDeps;
  const lanzar = (d: ReminderDeps) => launchRepurchaseReminders({ organizationId: "o1", flowId: "f1", triggeredBy: null, source: "auto" }, d);
  const contextOf = (d: ReturnType<typeof deps>, contactId: string) =>
    (d.enqueue.mock.calls as unknown as [{ contactId: string; context: Record<string, unknown> }][]).find((c) => c[0].contactId === contactId)![0].context;

  it("la ejecución permite abrir el chat solo a quien no lo tiene", async () => {
    const d = deps([candidate("sin"), candidate("con", { reachable: true })], [tpl("a")]);
    expect(await lanzar(d)).toMatchObject({ enqueued: 2, skipped: [] });
    expect(contextOf(d, "sin").openChat).toBe(true);
    expect(contextOf(d, "con")).not.toHaveProperty("openChat");
  });

  it("con texto libre más adelante no se abre chat: queda omitido y sin registro", async () => {
    const d = deps([candidate("sin")], [tpl("a"), text("b")], [edge("a", "b")]);
    expect(await lanzar(d)).toMatchObject({ enqueued: 0, skipped: [{ contactId: "sin", reason: "no_chat" }] });
    expect(d.claim).not.toHaveBeenCalled();
  });

  const settings = async () => ({ ...REPURCHASE_SETTINGS_DEFAULTS, flowId: "f1", lastAutoRunOn: null });
  const recordar = (d: ReminderDeps) => remindContact({ organizationId: "o1", contactId: "sin", userId: "u1" }, d, () => true, settings);

  it("«Recordar»: si el flujo no puede abrir el chat, ofrece WhatsApp y lo registra como abierto", async () => {
    const d = deps([candidate("sin")], [tpl("a"), text("b")], [edge("a", "b")]);
    const r = await recordar(d);
    expect(r).toMatchObject({ channel: "wa_link", note: expect.stringContaining("no puede abrir") });
    expect((r as { url: string }).url).toContain("https://wa.me/51999000111?text=");
    expect(d.claim).toHaveBeenCalledWith(expect.objectContaining({ channel: "wa_link", outcome: "opened", flowId: null }));
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it("«Recordar»: sin número no hay enlace ni registro", async () => {
    const d = deps([candidate("sin", { phone: null, canOpenChat: false })], [tpl("a")]);
    expect(await recordar(d)).toEqual({ channel: "none", reason: "no_phone" });
    expect(d.claim).not.toHaveBeenCalled();
  });
});
