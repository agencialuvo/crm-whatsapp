import { describe, expect, it, vi } from "vitest";
import { readRepurchaseContext, renderVars } from "@/lib/automation";
import {
  REMINDER_AUTO_MAX_PER_RUN,
  REMINDER_COOLDOWN_DEFAULT,
  buildRepurchaseRunContext,
  dayInWords,
  decideReminder,
  reminderLinkText,
  reminderLinkUrl,
  repurchaseDedupeKey,
  repurchaseSettingsSchema,
} from "@/lib/salon/repurchase-reminder";
import { computeRepurchase, type CycleClientInput } from "@/lib/salon/insights";
import {
  launchRepurchaseReminders,
  type ReminderAudience,
  type ReminderCandidate,
  type ReminderDeps,
  type ReminderRow,
} from "@/server/business/repurchase-reminders";

/** Paso 2 del Ciclo de recompra: reglas del recordatorio, variables del motor y lanzamiento (sin base de datos). */

const base = {
  status: "due" as const,
  mode: "manual" as const,
  includeSoon: false,
  optedOut: false,
  reachable: true,
  viaEngine: true,
  lastVisit: "2026-06-08",
  today: "2026-06-20",
  cooldownDays: 14,
  previous: [],
};

describe("decideReminder (reglas del recordatorio)", () => {
  it("a quien ya le toca, con chat y sin historial de recordatorios, se le puede recordar", () => {
    expect(decideReminder(base)).toEqual({ send: true });
    expect(decideReminder({ ...base, status: "soon" })).toEqual({ send: true }); // manual: también «por vencer»
  });

  it("perdidos y quien no le toca no son recordatorio", () => {
    expect(decideReminder({ ...base, status: "lost" })).toEqual({ send: false, reason: "lost" });
    expect(decideReminder({ ...base, status: null })).toEqual({ send: false, reason: "not_due" });
  });

  it("el automático solo avisa a «Ya les toca», salvo que el negocio incluya «Por vencer»", () => {
    expect(decideReminder({ ...base, mode: "auto", status: "soon" })).toEqual({ send: false, reason: "not_due" });
    expect(decideReminder({ ...base, mode: "auto", status: "soon", includeSoon: true })).toEqual({ send: true });
    expect(decideReminder({ ...base, mode: "auto" })).toEqual({ send: true });
  });

  it("la baja manda sobre todo, también sobre el respaldo con enlace", () => {
    expect(decideReminder({ ...base, optedOut: true })).toEqual({ send: false, reason: "opted_out" });
    expect(decideReminder({ ...base, optedOut: true, viaEngine: false })).toEqual({ send: false, reason: "opted_out" });
  });

  it("una vez por ausencia: la misma última visita no se recuerda dos veces, aunque haya pasado el enfriamiento", () => {
    const previous = [{ day: "2026-05-01", lastVisit: "2026-06-08" }];
    expect(decideReminder({ ...base, previous })).toEqual({ send: false, reason: "same_episode" });
  });

  it("enfriamiento: otra ausencia dentro de los días mínimos se frena; pasado el plazo, no", () => {
    const recent = [{ day: "2026-06-10", lastVisit: "2026-04-01" }]; // hace 10 días < 14
    expect(decideReminder({ ...base, previous: recent })).toEqual({ send: false, reason: "cooldown" });
    const old = [{ day: "2026-06-05", lastVisit: "2026-04-01" }]; // hace 15 días
    expect(decideReminder({ ...base, previous: old })).toEqual({ send: true });
    expect(REMINDER_COOLDOWN_DEFAULT).toBe(14);
  });

  it("por el motor exige chat real; el respaldo con enlace no", () => {
    expect(decideReminder({ ...base, reachable: false })).toEqual({ send: false, reason: "no_chat" });
    expect(decideReminder({ ...base, reachable: false, viaEngine: false })).toEqual({ send: true });
  });
});

describe("variables del recordatorio en el motor", () => {
  const ctx = buildRepurchaseRunContext({ status: "due", daysSince: 12, cycleDays: 10, cycleSource: "own", lastVisit: "2026-06-08" });

  it("{{dias_sin_venir}}, {{ciclo}} y {{ultima_visita}} salen del contexto, sin hablar de citas ni de un rubro", () => {
    const out = renderVars("Hola {{nombre}}: hace {{dias_sin_venir}} días (sueles volver cada {{ciclo}}). Última: {{ultima_visita}}.", {
      name: "Ana",
      repurchase: ctx,
    });
    expect(out).toBe("Hola Ana: hace 12 días (sueles volver cada 10). Última: 8 de junio.");
  });

  it("fuera de un recordatorio salen vacías (nunca «undefined»)", () => {
    expect(renderVars("a{{dias_sin_venir}}b{{ciclo}}c{{ultima_visita}}d", { name: null })).toBe("abcd");
  });

  it("el contexto de una ejecución se lee con forma estricta", () => {
    expect(readRepurchaseContext({ repurchase: ctx })).toMatchObject({ status: "due", daysSince: 12, cycleDays: 10, cycleSource: "own" });
    expect(readRepurchaseContext({ repurchase: { status: "lost", daysSince: 1, cycleDays: 1 } })).toBeNull();
    expect(readRepurchaseContext({ repurchase: { status: "due", daysSince: "x", cycleDays: 1 } })).toBeNull();
    expect(readRepurchaseContext({})).toBeNull();
    expect(readRepurchaseContext(null)).toBeNull();
  });

  it("la llave de la ejecución es una por ausencia y la fecha en palabras es de la zona del negocio", () => {
    expect(repurchaseDedupeKey("2026-06-08")).toBe("repurchase:2026-06-08");
    expect(dayInWords("2026-12-01")).toBe("1 de diciembre");
    expect(dayInWords("basura")).toBe("");
  });
});

describe("respaldo con enlace de WhatsApp", () => {
  it("solo con un celular de dígitos; el texto es neutro de rubro", () => {
    expect(reminderLinkUrl(null, "Ana", 5)).toBeNull();
    expect(reminderLinkUrl("bsuid:abc", "Ana", 5)).toBeNull();
    const url = reminderLinkUrl("51999888777", "Ana Pérez", 12)!;
    expect(url.startsWith("https://wa.me/51999888777?text=")).toBe(true);
    const text = reminderLinkText("Ana Pérez", 12);
    expect(text).toContain("Ana");
    expect(text).toContain("12 días");
    expect(text).not.toMatch(/cita|agend|corte|barber/i);
  });
});

describe("ajustes", () => {
  it("valida rangos y no admite campos de más", () => {
    const ok = { autoEnabled: false, flowId: null, cooldownDays: 14, includeSoon: false, sendHour: 10 };
    expect(repurchaseSettingsSchema.safeParse(ok).success).toBe(true);
    expect(repurchaseSettingsSchema.safeParse({ ...ok, cooldownDays: 1 }).success).toBe(false);
    expect(repurchaseSettingsSchema.safeParse({ ...ok, sendHour: 24 }).success).toBe(false);
    expect(repurchaseSettingsSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
});

/* ------------------------------ lanzamiento con dependencias simuladas ------------------------------ */

const cand = (id: string, over: Partial<ReminderCandidate> = {}): ReminderCandidate => ({
  id,
  name: `Cliente ${id}`,
  phone: "51999888777",
  status: "due",
  daysSince: 12,
  cycleDays: 10,
  cycleSource: "own",
  lastVisit: "2026-06-08",
  optedOut: false,
  reachable: true,
  canOpenChat: true,
  previous: [],
  ...over,
});

function fakeDeps(clients: ReminderCandidate[], over: Partial<ReminderDeps> = {}, audience: Partial<ReminderAudience> = {}) {
  const claims: ReminderRow[] = [];
  const released: string[] = [];
  const enqueued: { contactId: string; context: Record<string, unknown> }[] = [];
  const deps: ReminderDeps = {
    loadFlow: async (_o, id) => ({ id, triggerType: "manual", active: true }),
    audience: async () => ({ today: "2026-06-20", cooldownDays: 14, includeSoon: false, clients, ...audience }),
    claim: vi.fn(async (row) => {
      if (claims.some((c) => c.contactId === row.contactId && c.lastVisit === row.lastVisit)) return false;
      claims.push(row);
      return true;
    }),
    release: vi.fn(async (i) => void released.push(i.contactId)),
    enqueue: vi.fn(async (i) => (enqueued.push({ contactId: i.contactId, context: i.context }), true)),
    now: () => new Date("2026-06-20T15:00:00Z"),
    ...over,
  };
  return { deps, claims, released, enqueued };
}

const launch = (deps: ReminderDeps, extra: Record<string, unknown> = {}) =>
  launchRepurchaseReminders({ organizationId: "o1", flowId: "f1", triggeredBy: "u1", ...extra } as never, deps);

describe("launchRepurchaseReminders", () => {
  it("encola por el motor con el contexto del ciclo y deja el registro (canal, origen, ciclo, días sin venir)", async () => {
    const f = fakeDeps([cand("a")]);
    const r = await launch(f.deps, { contactIds: ["a"] });
    expect(r).toMatchObject({ attempted: 1, enqueued: 1, remaining: 0 });
    expect(f.claims[0]).toMatchObject({ contactId: "a", channel: "engine", origin: "manual", outcome: "queued", status: "due", cycleDays: 10, cycleSource: "own", daysSince: 12, flowId: "f1", userId: "u1" });
    expect(f.enqueued[0]!.context).toMatchObject({ source: "repurchase", mode: "manual", repurchase: { daysSince: 12, cycleDays: 10, cycleSource: "own", lastVisitLabel: "8 de junio" } });
  });

  it("un flujo inexistente, que no es manual o apagado se rechaza con su código", async () => {
    await expect(launch(fakeDeps([], { loadFlow: async () => null }).deps)).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(launch(fakeDeps([], { loadFlow: async (_o, id) => ({ id, triggerType: "birthday", active: true }) }).deps)).rejects.toMatchObject({ code: "not_manual_flow" });
    await expect(launch(fakeDeps([], { loadFlow: async (_o, id) => ({ id, triggerType: "manual", active: false }) }).deps)).rejects.toMatchObject({ code: "flow_inactive", status: 409 });
  });

  it("una plantilla con un valor vacío se avisa ANTES de enviar", async () => {
    const f = fakeDeps([cand("a")], {
      templateGaps: async () => [{ stepId: "s", templateId: "t", templateName: "Recordatorio", gaps: [{ index: 1, source: "{{descuento}}" } as never] }],
    });
    await expect(launch(f.deps)).rejects.toMatchObject({ code: "missing_variable", status: 422 });
    expect(f.claims).toHaveLength(0);
  });

  it("no manda a quien pidió la baja, ni a quien no tiene chat, ni a quien ya se le recordó, y dice por qué", async () => {
    const f = fakeDeps([
      cand("baja", { optedOut: true }),
      cand("sinchat", { reachable: false }),
      cand("ya", { previous: [{ day: "2026-05-01", lastVisit: "2026-06-08" }] }),
      cand("frio", { lastVisit: "2026-06-09", previous: [{ day: "2026-06-15", lastVisit: "2026-03-01" }] }),
      cand("ok"),
    ]);
    const r = await launch(f.deps, { contactIds: ["baja", "sinchat", "ya", "frio", "ok", "fuera"] });
    expect(r.enqueued).toBe(1);
    expect(Object.fromEntries(r.skipped.map((s) => [s.contactId, s.reason]))).toEqual({
      baja: "opted_out",
      sinchat: "no_chat",
      ya: "same_episode",
      frio: "cooldown",
      fuera: "not_listed",
    });
    expect(f.enqueued.map((e) => e.contactId)).toEqual(["ok"]);
  });

  it("dos lanzamientos con la misma ausencia (botón + automático) no duplican", async () => {
    const f = fakeDeps([cand("a")]);
    expect((await launch(f.deps, { contactIds: ["a"] })).enqueued).toBe(1);
    const again = await launch(f.deps, { contactIds: ["a"] });
    expect(again.enqueued).toBe(0);
    expect(again.skipped).toEqual([{ contactId: "a", reason: "same_episode" }]);
    expect(f.enqueued).toHaveLength(1);
  });

  it("si el encolado falla se suelta el registro (vuelve a ser elegible) y se sigue con los demás", async () => {
    let n = 0;
    const f = fakeDeps([cand("a"), cand("b")], {
      enqueue: vi.fn(async (i) => {
        if (i.contactId === "a") throw new Error("boom");
        n += 1;
        return true;
      }),
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await launch(f.deps);
    expect(r.enqueued).toBe(1);
    expect(n).toBe(1);
    expect(f.released).toEqual(["a"]);
    expect(r.skipped).toEqual([{ contactId: "a", reason: "error" }]);
  });

  it("si ya había una ejecución con esa llave, no se reenvía y el registro queda", async () => {
    const f = fakeDeps([cand("a")], { enqueue: vi.fn(async () => false) });
    const r = await launch(f.deps);
    expect(r.enqueued).toBe(0);
    expect(r.skipped).toEqual([{ contactId: "a", reason: "same_episode" }]);
    expect(f.released).toEqual([]);
  });

  it("el automático solo toma «Ya les toca» y respeta el tope por pasada; el resto queda como pendiente", async () => {
    const many = Array.from({ length: REMINDER_AUTO_MAX_PER_RUN + 5 }, (_, i) => cand(`c${i}`));
    const f = fakeDeps([cand("soon", { status: "soon" }), ...many]);
    const r = await launch(f.deps, { source: "auto", triggeredBy: null });
    expect(r.enqueued).toBe(REMINDER_AUTO_MAX_PER_RUN);
    expect(r.remaining).toBe(5);
    expect(f.enqueued.some((e) => e.contactId === "soon")).toBe(false);
    expect(f.claims[0]).toMatchObject({ origin: "auto", userId: null });
  });
});

describe("lista del Panel", () => {
  const every = (start: string, step: number, n: number) =>
    Array.from({ length: n }, (_, i) => new Date(Date.parse(`${start}T00:00:00Z`) + i * step * 86_400_000).toISOString().slice(0, 10));
  const client = (id: string): CycleClientInput => ({ id, name: id, phone: null, days: every("2026-04-19", 10, 6) });

  it("con un límite mayor devuelve todos los clientes (el servidor frena a los ya recordados antes de recortar a 5)", () => {
    const clients = Array.from({ length: 8 }, (_, i) => client(`c${i}`));
    expect(computeRepurchase(clients, "2026-06-20").reminders.list).toHaveLength(5);
    expect(computeRepurchase(clients, "2026-06-20", undefined, Number.POSITIVE_INFINITY).reminders.list).toHaveLength(8);
  });
});
