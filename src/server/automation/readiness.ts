import { asc, eq, gte, lt, sql } from "drizzle-orm";
import { endOfMonthISO } from "@/lib/automation-dates";
import { birthdaySendAt, parseTriggerConfig, renderVars } from "@/lib/automation";
import { chatlessReadiness, describeVariableGaps } from "@/lib/automation-reach";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { buildBirthdayRunContext } from "@/lib/salon/birthday-rescue";
import { buildRepurchaseRunContext } from "@/lib/salon/repurchase-reminder";
import { addDaysISO, todayInTz } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { dbTriggerStore } from "@/server/automation/trigger-store";
import { gapsOf, loadFlowTemplateSteps } from "@/server/automation/variable-check";

/**
 * Automatizaciones — ¿el flujo está listo para encenderse? y ¿qué tiene programado?
 *
 * - `blocks`: lo que hace fallar el envío seguro (una plantilla sin aprobar, una variable que saldría vacía con los
 *   datos que ese disparador conoce). Encender el flujo con algo aquí responde 422 `flow_not_ready`.
 * - `warnings`: lo que no lo impide pero conviene saber (el primer mensaje es texto libre y el disparador puede llegar
 *   fuera de la ventana de 24 h; un cumpleaños que no es solo de plantillas no llega a quien no tiene chat).
 * - `schedule`: «Programados hoy» y la próxima ejecución, de la cola real (y el próximo cumpleaños en los de cumpleaños).
 */

export type FlowReadiness = {
  blocks: string[];
  warnings: string[];
  schedule: {
    /** Envíos pendientes en la cola para hoy (día del negocio). */
    today: number;
    /** La próxima tarea pendiente (ISO) o `null`. */
    next: string | null;
    /** Cumpleaños: el próximo día con saludos y cuántos clientes (sin bajas). */
    nextBirthday: { date: string; contacts: number } | null;
  };
};

/** Disparadores que pueden llegar cuando el cliente no escribió en las últimas 24 h. */
const MAY_BE_OUTSIDE_WINDOW = new Set([
  "birthday",
  "booking_reminder",
  "manual",
  "tag_added",
  "stage_changed",
  "booking_created",
  "booking_confirmed",
  "booking_no_show",
  "booking_completed",
  "sale_completed",
  "loyalty_reward_unlocked",
  "loyalty_stamp_earned",
  "loyalty_reward_redeemed",
  "loyalty_reward_expiring",
  "ad_referral",
]);

const BOOKING_TRIGGERS = new Set(["booking_reminder", "booking_created", "booking_confirmed", "booking_no_show", "booking_completed"]);

/** Las variables que ese disparador sí llena, con un valor de muestra (las demás saldrían vacías). */
export function sampleRender(triggerType: string, today: string): (raw: string) => string {
  const booking = BOOKING_TRIGGERS.has(triggerType);
  const vars = {
    name: "Cliente",
    fecha: booking ? "mañana" : null,
    hora: booking ? "10:00 a.m." : null,
    servicio: booking || triggerType === "ad_referral" || triggerType === "sale_completed" ? "Servicio" : null,
    // Una cita por enlace de reserva llena `{{evento}}`, `{{lugar}}`, `{{enlace_gestion}}`… (en otra cita salen vacías).
    bookingLink: booking
      ? { eventName: "Evento", modalityLabel: "Presencial", place: "Lugar", meetingLink: "https://enlace", staffName: "Profesional", manageUrl: "https://enlace/cita", answers: "Pregunta: respuesta" }
      : null,
    loyalty:
      triggerType === "loyalty_reward_unlocked" || triggerType === "loyalty_stamp_earned" || triggerType === "loyalty_reward_expiring"
        ? { milestoneStamps: 5, title: "Premio", discountPercentage: 10, currentStamps: 5, stampsAdded: 1, stampsToNext: 1, nextTitle: "Premio", expiresOn: addDaysISO(today, 30) }
        : // El premio canjeado ya se entregó: no tiene vencimiento, y `{{vence}}` saldría vacío (se avisa al activar).
          triggerType === "loyalty_reward_redeemed"
          ? { milestoneStamps: 5, title: "Premio", discountPercentage: 10, currentStamps: 0, stampsAdded: null, stampsToNext: null, nextTitle: null, expiresOn: null }
          : null,
    sale:
      triggerType === "sale_completed"
        ? { saleId: "sale", amountCents: 1000, paymentMethod: null, itemName: "Servicio", bookingId: null }
        : null,
    // Un flujo manual puede ser el del rescate de fin de mes: sus variables existen (el % se revisa al lanzarlo).
    birthday: triggerType === "manual" ? buildBirthdayRunContext({ today, birthdayDay: 1, benefit: "beneficio", percent: 10 }) : null,
    // Un flujo manual también es el del recordatorio de recompra: `{{dias_sin_venir}}`, `{{ciclo}}`, `{{ultima_visita}}`.
    repurchase:
      triggerType === "manual"
        ? buildRepurchaseRunContext({ status: "due", daysSince: 30, cycleDays: 25, cycleSource: "own", lastVisit: today })
        : null,
    // Un saludo de cumpleaños trae su vigencia (cierre del mes del cumpleaños): `{{vigencia}}`.
    birthdayValidUntil: triggerType === "birthday" ? endOfMonthISO(today) : null,
    // Las fechas dinámicas existen con cualquier disparador: se calculan con el «hoy» del negocio.
    dates: { today },
  };
  // `{{vars.clave}}` solo sale con un valor si algún paso la fijó antes: aquí se da por buena (no se puede saber sin ejecutar).
  // El resto se renderiza con las variables REALES: un `{{...}}` ajeno se deja literal, no se confunde con una variable vacía.
  return (raw) => (/\{\{\s*vars\./i.test(raw) ? "x" : renderVars(raw, vars));
}

export async function flowReadiness(organizationId: string, flowId: string, now: Date = new Date()): Promise<FlowReadiness> {
  const db = getDb();
  const f = schema.automationFlow;
  const [flow] = await db
    .select({ triggerType: f.triggerType, triggerConfig: f.triggerConfig })
    .from(f)
    .where(scoped(f.organizationId, organizationId, eq(f.id, flowId)))
    .limit(1);
  const empty: FlowReadiness = { blocks: [], warnings: [], schedule: { today: 0, next: null, nextBirthday: null } };
  if (!flow) return empty;

  const timezone = await businessTimezone(organizationId);
  const today = todayInTz(now, timezone);
  const [plan, steps] = await Promise.all([dbTriggerStore.sendPlan!(organizationId, flowId), loadFlowTemplateSteps(organizationId, flowId)]);
  const nameOf = new Map(steps.map((s) => [s.stepId, s.templateName]));

  const blocks: string[] = [];
  for (const s of plan.sends) {
    if (s.kind === "template" && !s.templateApproved) {
      blocks.push(`La plantilla «${nameOf.get(s.stepId) ?? "sin nombre"}» no está aprobada por WhatsApp: no se puede enviar.`);
    }
  }
  for (const g of gapsOf(steps, sampleRender(flow.triggerType, today))) {
    blocks.push(`${describeVariableGaps(g.templateName, g.gaps)} Con este disparador esa variable queda vacía y WhatsApp rechaza el mensaje.`);
  }

  const warnings: string[] = [];
  if (plan.first && plan.first.kind !== "template" && MAY_BE_OUTSIDE_WINDOW.has(flow.triggerType)) {
    warnings.push(
      "El primer mensaje es texto libre o un adjunto: solo llega a quien te escribió en las últimas 24 h. Para llegar a todos, usa una plantilla aprobada."
    );
  }
  if (flow.triggerType === "birthday" && !chatlessReadiness(plan).ok) {
    warnings.push("Los clientes sin chat no recibirán este saludo: a ellos solo se les puede escribir si todos los mensajes del flujo son plantillas aprobadas.");
  }

  // Programados: la cola real.
  const q = schema.automationQueue;
  const dayStart = birthdaySendAt(today, 0, timezone);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const dayEnd = birthdaySendAt(tomorrow, 0, timezone);
  const [counts, nextRow] = await Promise.all([
    dayStart && dayEnd
      ? db
          .select({ n: sql<number>`count(*)::int` })
          .from(q)
          .where(scoped(q.organizationId, organizationId, eq(q.flowId, flowId), eq(q.status, "pending"), gte(q.scheduledFor, dayStart), lt(q.scheduledFor, dayEnd)))
      : Promise.resolve([{ n: 0 }]),
    db
      .select({ at: q.scheduledFor })
      .from(q)
      .where(scoped(q.organizationId, organizationId, eq(q.flowId, flowId), eq(q.status, "pending")))
      .orderBy(asc(q.scheduledFor))
      .limit(1),
  ]);

  let nextBirthday: FlowReadiness["schedule"]["nextBirthday"] = null;
  if (flow.triggerType === "birthday") {
    const offset = parseTriggerConfig(flow.triggerConfig).daysOffset ?? 0;
    const c = schema.contact;
    // Los próximos 60 días: el primero con cumpleañeros (el saludo sale `offset` días antes/después del cumpleaños).
    const rows = await db
      .select({ day: c.birthdayDay, month: c.birthdayMonth, n: sql<number>`count(*)::int` })
      .from(c)
      .where(scoped(c.organizationId, organizationId, sql`${c.optedOutAt} is null`, sql`${c.birthdayDay} is not null`))
      .groupBy(c.birthdayDay, c.birthdayMonth);
    const byDay = new Map(rows.map((r) => [`${r.month}-${r.day}`, r.n]));
    for (let i = 0; i < 60 && !nextBirthday; i++) {
      const sendDay = new Date(Date.parse(`${today}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
      const bday = new Date(Date.parse(`${sendDay}T00:00:00Z`) - offset * 86_400_000);
      const n = byDay.get(`${bday.getUTCMonth() + 1}-${bday.getUTCDate()}`) ?? 0;
      if (n > 0) nextBirthday = { date: sendDay, contacts: n };
    }
  }

  return {
    blocks,
    warnings,
    schedule: { today: counts[0]?.n ?? 0, next: nextRow[0]?.at?.toISOString() ?? null, nextBirthday },
  };
}
