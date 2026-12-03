import { and, eq, gte, inArray, notLike, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { ALERT_REASON_ACTION, classifyFailure, summarizeReasons, type AlertReason } from "@/lib/salon/birthday-rescue";
import { todayInTz } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { claimBirthdayAlert } from "@/server/business/birthday-monitor";
import { notify } from "@/server/notifications/service";

/**
 * Automatizaciones — aviso en la campanita cuando un envío FALLA, en cualquier flujo (los de cumpleaños ya los vigila
 * `birthday-monitor.ts`). Mira las ejecuciones que terminaron `failed` en las últimas 24 h y avisa una vez por flujo y
 * día, y otra solo si crecen los afectados (el mismo control `birthday_alert`). La baja no se avisa. Nunca lanza.
 */

const LOOKBACK_MS = 24 * 60 * 60_000;

export async function runFailureAlerts(now: Date = new Date()): Promise<{ alerts: number }> {
  const since = new Date(now.getTime() - LOOKBACK_MS);
  const r = schema.automationRun;
  let alerts = 0;
  let orgs: string[] = [];
  try {
    // Solo la lista de a quién recorrer (como el barrido de disparadores); los datos de cada negocio van por `scoped()`.
    orgs = (
      await getDb()
        .selectDistinct({ id: r.organizationId })
        .from(r)
        .where(and(eq(r.status, "failed"), gte(r.endedAt, since)))
    ).map((x) => x.id);
  } catch (err) {
    console.warn(`[automatizaciones] no pude revisar los envíos fallidos: ${err}`);
    return { alerts };
  }
  for (const organizationId of orgs) {
    try {
      alerts += await checkOrganization(organizationId, since, now);
    } catch (err) {
      console.warn(`[automatizaciones] no pude avisar los fallos de ${organizationId}: ${err}`);
    }
  }
  return { alerts };
}

async function checkOrganization(organizationId: string, since: Date, now: Date): Promise<number> {
  const r = schema.automationRun;
  const f = schema.automationFlow;
  const runs = await getDb()
    .select({
      flowId: r.flowId,
      contactId: r.contactId,
      status: r.status,
      error: sql<string | null>`(select q.error from ${schema.automationQueue} q where q.run_id = ${r.id} and q.organization_id = ${organizationId} and q.status in ('failed', 'cancelled') order by q.created_at desc limit 1)`,
    })
    .from(r)
    .innerJoin(f, and(eq(f.id, r.flowId), eq(f.organizationId, organizationId)))
    .where(
      scoped(
        r.organizationId,
        organizationId,
        eq(r.status, "failed"),
        gte(r.endedAt, since),
        sql`${f.triggerType} <> 'birthday'`,
        notLike(r.dedupeKey, "birthday_rescue:%")
      )
    );
  const byFlow = new Map<string, { contacts: Set<string>; reasons: AlertReason[] }>();
  for (const run of runs) {
    const reason = classifyFailure({ runStatus: run.status, error: run.error });
    if (!reason) continue;
    const g = byFlow.get(run.flowId) ?? { contacts: new Set<string>(), reasons: [] };
    if (!g.contacts.has(run.contactId)) {
      g.contacts.add(run.contactId);
      g.reasons.push(reason);
    }
    byFlow.set(run.flowId, g);
  }
  if (byFlow.size === 0) return 0;

  const flows = await getDb()
    .select({ id: f.id, name: f.name, triggerType: f.triggerType })
    .from(f)
    .where(scoped(f.organizationId, organizationId, inArray(f.id, [...byFlow.keys()])));
  const day = todayInTz(now, await businessTimezone(organizationId));
  let alerts = 0;
  for (const flow of flows) {
    const g = byFlow.get(flow.id)!;
    const count = g.contacts.size;
    if (!(await claimBirthdayAlert(organizationId, `send_failed:${flow.id}:${day}`, count))) continue;
    const counts = new Map<AlertReason, number>();
    for (const x of g.reasons) counts.set(x, (counts.get(x) ?? 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const todo = top && ALERT_REASON_ACTION[top] ? ` Qué hacer: ${ALERT_REASON_ACTION[top]}` : "";
    await notify(organizationId, {
      title: "Falló un envío de una automatización",
      message: `«${flow.name}» no pudo enviar a ${count} cliente${count === 1 ? "" : "s"} en las últimas 24 h. Motivo: ${summarizeReasons(g.reasons)}.${todo}`,
      category: "whatsapp",
      link: flow.triggerType === "ad_referral" ? `/automatizaciones/pendientes?flujo=${flow.id}` : `/automatizaciones/${flow.id}`,
    });
    alerts += 1;
  }
  return alerts;
}
