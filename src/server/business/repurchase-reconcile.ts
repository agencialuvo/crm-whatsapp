import { and, desc, eq, gte, inArray, like } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { decideReminderOutcome, type ReminderRunEvidence } from "@/lib/salon/repurchase-reminder";
import { todayInTz } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { claimBirthdayAlert } from "@/server/business/birthday-monitor";
import { notify } from "@/server/notifications/service";

/**
 * Ciclo de recompra — el registro sigue a lo que de verdad pasó. El registro se reclama al encolar (para no duplicar),
 * pero el motor puede no enviar: ventana, plantilla, tope, monedas, baja, o WhatsApp rechaza la entrega después. Aquí se
 * contrasta con la ejecución, su historial y el mensaje: lo que no salió queda `failed` y deja de bloquear.
 * Se corre antes de leer los registros (Panel, «Recordar» y automático). Los fallos de la ejecución ya los avisa
 * `failure-alerts.ts`; aquí se avisa el rechazo de ENTREGA, que no deja la ejecución en `failed`.
 */

/** Cuánto hacia atrás se revisa (un mensaje «enviado» todavía puede ser rechazado después). */
const LOOKBACK_MS = 30 * 24 * 60 * 60_000;

export type ReconcileRow = { id: string; contactId: string; lastVisit: string; flowId: string | null; outcome: "queued" | "sent"; createdAt: Date };

export type ReconcileDeps = {
  pending(organizationId: string, since: Date): Promise<ReconcileRow[]>;
  /** La última ejecución de cada registro, por `id` del registro. */
  evidence(organizationId: string, rows: ReconcileRow[]): Promise<Map<string, ReminderRunEvidence>>;
  /** Cambia el resultado solo si sigue siendo el que se leyó. */
  mark(organizationId: string, id: string, from: ReconcileRow["outcome"], to: "sent" | "failed"): Promise<boolean>;
  alertDelivery(organizationId: string, count: number, now: Date): Promise<void>;
};

export const dbReconcileDeps: ReconcileDeps = {
  async pending(organizationId, since) {
    const r = schema.repurchaseReminder;
    const rows = await getDb()
      .select({ id: r.id, contactId: r.contactId, lastVisit: r.lastVisit, flowId: r.flowId, outcome: r.outcome, createdAt: r.createdAt })
      .from(r)
      .where(
        scoped(r.organizationId, organizationId, and(eq(r.channel, "engine"), inArray(r.outcome, ["queued", "sent"]), gte(r.createdAt, since)))
      );
    return rows as ReconcileRow[];
  },
  async evidence(organizationId, rows) {
    const out = new Map<string, ReminderRunEvidence>();
    const run = schema.automationRun;
    const q = schema.automationQueue;
    const log = schema.automationExecutionLog;
    for (const row of rows) {
      // Sin flujo (se borró, con sus ejecuciones) no hay con qué comprobarlo: se deja como está.
      if (!row.flowId) continue;
      const [last] = await getDb()
        .select({ id: run.id, status: run.status })
        .from(run)
        .where(
          scoped(
            run.organizationId,
            organizationId,
            and(eq(run.flowId, row.flowId), eq(run.contactId, row.contactId), like(run.dedupeKey, `repurchase:${row.lastVisit}%`))
          )
        )
        .orderBy(desc(run.startedAt))
        .limit(1);
      if (!last) continue;
      const logs = await getDb()
        .select({ metadata: log.metadata })
        .from(log)
        .innerJoin(q, eq(q.id, log.queueId))
        .where(scoped(log.organizationId, organizationId, and(eq(q.runId, last.id), eq(log.status, "success"))));
      // Solo los pasos que mandaron un mensaje (etiquetar o esperar no cuentan como recordatorio).
      const ids = logs
        .map((l) => (l.metadata as { messageId?: unknown } | null)?.messageId)
        .filter((x): x is string => typeof x === "string");
      const m = schema.message;
      const messages = ids.length
        ? await getDb().select({ id: m.id, status: m.status }).from(m).where(scoped(m.organizationId, organizationId, inArray(m.id, ids)))
        : [];
      const statusOf = new Map(messages.map((x) => [x.id, x.status as string]));
      out.set(row.id, { status: last.status, sends: ids.map((id) => statusOf.get(id) ?? null) });
    }
    return out;
  },
  async mark(organizationId, id, from, to) {
    const r = schema.repurchaseReminder;
    const rows = await getDb()
      .update(r)
      .set({ outcome: to })
      .where(scoped(r.organizationId, organizationId, and(eq(r.id, id), eq(r.outcome, from))))
      .returning({ id: r.id });
    return rows.length > 0;
  },
  async alertDelivery(organizationId, count, now) {
    const day = todayInTz(now, await businessTimezone(organizationId));
    if (!(await claimBirthdayAlert(organizationId, `repurchase_delivery:${day}`, count))) return;
    await notify(organizationId, {
      title: "WhatsApp no entregó un recordatorio de recompra",
      message: `${count} recordatorio${count === 1 ? "" : "s"} no se entregó. Puedes reintentar desde Panel → Ciclo de recompra.`,
      category: "whatsapp",
      link: "/panel",
    });
  },
};

/** Pone al día los registros de una organización. Nunca lanza. */
export async function reconcileRepurchaseReminders(
  organizationId: string,
  now: Date = new Date(),
  deps: ReconcileDeps = dbReconcileDeps
): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 };
  try {
    const rows = await deps.pending(organizationId, new Date(now.getTime() - LOOKBACK_MS));
    if (rows.length === 0) return result;
    const evidence = await deps.evidence(organizationId, rows);
    let rejected = 0;
    for (const row of rows) {
      if (!row.flowId) continue;
      const run = evidence.get(row.id) ?? null;
      // Uno ya confirmado solo cambia si sus mensajes dicen lo contrario.
      if (row.outcome === "sent" && !run?.sends.length) continue;
      const next = decideReminderOutcome({ run, ageMs: now.getTime() - row.createdAt.getTime() });
      if (next === "queued" || next === row.outcome) continue;
      if (!(await deps.mark(organizationId, row.id, row.outcome, next))) continue;
      result[next] += 1;
      if (next === "failed" && run?.sends.length) rejected += 1;
    }
    if (rejected > 0) await deps.alertDelivery(organizationId, rejected, now);
  } catch (err) {
    console.error(`[recompra] no se pudo poner al día los recordatorios de ${organizationId}:`, err);
  }
  return result;
}
