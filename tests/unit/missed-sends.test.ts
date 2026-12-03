import { describe, expect, it } from "vitest";
import type { SendPlan } from "@/lib/automation-reach";
import {
  decideMissedSend,
  missedItemId,
  parseMissedItemId,
  resendDedupeKey,
  type MissedCheck,
} from "@/lib/missed-sends";
import { alertReasonOfSkip, birthdayAlertCopy, classifyFailure, expectedGreetingMisses } from "@/lib/salon/birthday-rescue";

/**
 * «Envíos pendientes» (reglas puras, sin base de datos): qué se puede mandar a mano con «Enviar ahora» y por qué no.
 * Nada fuera de fecha, Combo Fresh solo con plantillas aprobadas, sin chat solo con consentimiento, nunca dos veces.
 */

const NOW = new Date("2026-12-03T15:00:00Z");
const onlyTemplates: SendPlan = {
  sends: [{ stepId: "s1", kind: "template", templateId: "tpl", templateApproved: true }],
  first: { stepId: "s1", kind: "template", delayMs: 0 },
};
const freeText: SendPlan = {
  sends: [{ stepId: "s1", kind: "text", templateId: null, templateApproved: false }],
  first: { stepId: "s1", kind: "text", delayMs: 0 },
};

const base = (over: Partial<MissedCheck> = {}): MissedCheck => ({
  kind: "greeting",
  today: "2026-12-03",
  sendDate: "2026-12-03",
  alreadySent: false,
  flowActive: true,
  optedOut: false,
  hasChat: true,
  canOpenChat: true,
  consented: false,
  reachWithoutChat: false,
  plan: onlyTemplates,
  lastInboundAt: null,
  now: NOW,
  variableGaps: 0,
  ...over,
});

describe("decideMissedSend", () => {
  it("saludo del día con chat y plantilla: se puede enviar sin abrir chat", () => {
    expect(decideMissedSend(base())).toEqual({ ok: true, openChat: false });
  });

  it("el saludo (del día o previo) nunca sale fuera de fecha", () => {
    expect(decideMissedSend(base({ sendDate: "2026-12-02" }))).toEqual({ ok: false, block: "out_of_date" });
    expect(decideMissedSend(base({ sendDate: null }))).toEqual({ ok: false, block: "out_of_date" });
  });

  it("nunca dos veces y nunca a quien se dio de baja (aunque esté en fecha)", () => {
    expect(decideMissedSend(base({ alreadySent: true }))).toEqual({ ok: false, block: "already_sent" });
    expect(decideMissedSend(base({ optedOut: true }))).toEqual({ ok: false, block: "opted_out" });
  });

  it("rescate: solo en la ventana de cierre y si todavía hace falta", () => {
    const r = { kind: "rescue" as const, sendDate: null };
    expect(decideMissedSend(base({ ...r, rescueOpen: false }))).toEqual({ ok: false, block: "outside_window" });
    expect(decideMissedSend(base({ ...r, rescueOpen: true, rescueNotNeeded: true }))).toEqual({ ok: false, block: "not_needed" });
    expect(decideMissedSend(base({ ...r, rescueOpen: true }))).toEqual({ ok: true, openChat: false });
  });

  it("flujo apagado o variable vacía: bloqueado", () => {
    expect(decideMissedSend(base({ flowActive: false }))).toEqual({ ok: false, block: "flow_inactive" });
    expect(decideMissedSend(base({ variableGaps: 1 }))).toEqual({ ok: false, block: "missing_variable" });
  });

  it("Combo Fresh (anuncio): solo con plantillas aprobadas, aunque la ventana siga abierta", () => {
    const ad = { kind: "ad" as const, sendDate: null };
    expect(decideMissedSend(base({ ...ad, plan: freeText, lastInboundAt: new Date(NOW.getTime() - 60_000) }))).toEqual({
      ok: false,
      block: "needs_template",
    });
    const unapproved: SendPlan = { ...onlyTemplates, sends: [{ ...onlyTemplates.sends[0]!, templateApproved: false }] };
    expect(decideMissedSend(base({ ...ad, plan: unapproved }))).toEqual({ ok: false, block: "needs_template" });
    expect(decideMissedSend(base({ ...ad }))).toEqual({ ok: true, openChat: false });
  });

  it("con chat y texto libre: solo con la ventana de 24 h abierta", () => {
    expect(decideMissedSend(base({ plan: freeText, lastInboundAt: new Date(NOW.getTime() - 3_600_000) }))).toEqual({ ok: true, openChat: false });
    expect(decideMissedSend(base({ plan: freeText, lastInboundAt: new Date(NOW.getTime() - 25 * 3_600_000) }))).toEqual({
      ok: false,
      block: "window_closed",
    });
  });

  it("sin chat: opción encendida, número, consentimiento y solo plantillas; entonces abre el chat", () => {
    const noChat = { hasChat: false };
    expect(decideMissedSend(base({ ...noChat }))).toEqual({ ok: false, block: "chatless_off" });
    expect(decideMissedSend(base({ ...noChat, reachWithoutChat: true, canOpenChat: false }))).toEqual({ ok: false, block: "no_phone" });
    expect(decideMissedSend(base({ ...noChat, reachWithoutChat: true }))).toEqual({ ok: false, block: "no_consent" });
    expect(decideMissedSend(base({ ...noChat, reachWithoutChat: true, consented: true, plan: freeText }))).toEqual({
      ok: false,
      block: "needs_template",
    });
    expect(decideMissedSend(base({ ...noChat, reachWithoutChat: true, consented: true }))).toEqual({ ok: true, openChat: true });
  });
});

describe("identificador y llave del reenvío", () => {
  it("ida y vuelta, también con «|» en la llave original", () => {
    const id = missedItemId("ad", "aut_1", "ct_1", "ad_referral:123|x");
    expect(parseMissedItemId(id)).toEqual({ kind: "ad", flowId: "aut_1", contactId: "ct_1", key: "ad_referral:123|x" });
  });

  it("rechaza ids mal formados o de otro tipo", () => {
    expect(parseMissedItemId("greeting|aut_1|ct_1")).toBeNull();
    expect(parseMissedItemId("otro|aut_1|ct_1|k")).toBeNull();
    expect(parseMissedItemId("")).toBeNull();
  });

  it("la llave del reenvío es distinta de la original", () => {
    expect(resendDedupeKey("birthday:2026")).toBe("birthday:2026:reenvio");
  });
});

describe("aviso de «no se disparó»: motivo real y qué hacer", () => {
  it("cada omisión del barrido se traduce a su motivo; la baja no se avisa", () => {
    expect(alertReasonOfSkip("opted_out")).toBeNull();
    expect(alertReasonOfSkip("no_consent")).toBe("no_consent");
    expect(alertReasonOfSkip("no_chat")).toBe("chatless_off");
    expect(alertReasonOfSkip("needs_template")).toBe("needs_template");
    expect(alertReasonOfSkip("enabled_after_send")).toBe("late_enable");
    expect(alertReasonOfSkip("algo_nuevo")).toBe("not_queued");
    expect(alertReasonOfSkip(null)).toBeNull();
  });

  it("una variable vacía de la plantilla se reconoce como tal", () => {
    expect(classifyFailure({ logStatus: "failed", error: "Plantilla: falta {{2}}" })).toBe("missing_variable");
  });

  it("los clientes omitidos usan el motivo registrado (y la baja no cuenta)", () => {
    const misses = expectedGreetingMisses({
      today: "2026-12-03",
      year: 2026,
      flows: [{ id: "f", createdOn: "2026-01-01", daysOffset: 0 }],
      contacts: [
        { id: "a", day: 1, month: 12, createdOn: "2026-01-01", reachable: false, optedOut: false },
        { id: "b", day: 1, month: 12, createdOn: "2026-01-01", reachable: false, optedOut: false },
      ],
      started: new Set(),
      skipped: new Map([
        ["f|a", "no_consent"],
        ["f|b", null],
      ]),
    });
    expect(misses).toEqual([{ flowId: "f", contactId: "a", reason: "no_consent", sendDate: "2026-12-01" }]);
  });

  it("el texto invita a abrir la lista y dice qué hacer antes de cortarse", () => {
    const { message } = birthdayAlertCopy("greeting_not_fired", { flowName: "Saludo", count: 4, reasons: ["no_consent", "no_consent"] });
    expect(message).toContain("Ábrelo para ver a quiénes");
    expect(message).toContain("Qué hacer: Marca «Aceptó recibir WhatsApp»");
    expect(message.indexOf("Ábrelo")).toBeLessThan(message.indexOf("Motivo"));
  });
});
