import { sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import type { EmbudoCampanaDto } from "@/lib/segments/botones";
import { motivoOmisionTexto, VENTANA_CONVERSION_DIAS } from "@/lib/segments/campana";
import { campanaDedupeKey } from "@/server/segments/campanas";

const camp = schema.segmentCampaign;

const n = (v: unknown): number => {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
};

/**
 * Segmentos — el embudo de UNA campaña, de punta a punta: a cuántos alcanzaba el segmento, a quién no se le escribió
 * y por qué, cuántos se enviaron / entregaron / leyeron / fallaron, qué botón tocaron y cuántos agendaron o pagaron
 * DESPUÉS del envío. Solo lectura, todo acotado por organización y por la campaña; devuelve `null` si no existe (o es
 * de otra organización).
 *
 * «Entregado/leído» sale del estado del mensaje que dejó el motor al enviar (la tarea de la cola → su registro →
 * `message.status`, que va subiendo con los avisos de Meta): hasta que llegue el aviso, cuenta como enviado.
 */
export async function embudoDeCampana(org: string, campaignId: string): Promise<EmbudoCampanaDto | null> {
  const db = getDb();
  const [c] = await db
    .select({ audience: camp.audience })
    .from(camp)
    .where(scoped(camp.organizationId, org, sql`${camp.id} = ${campaignId}`))
    .limit(1);
  if (!c) return null;
  const audiencia = c.audience as { coinciden?: number; listos?: number; excluidos?: number };
  const key = campanaDedupeKey(campaignId);
  const dias = VENTANA_CONVERSION_DIAS;

  const [estados, motivos, entrega, resp, conv] = await Promise.all([
    db.execute(sql`
      select status, count(*)::int as n from segment_campaign_recipient
      where organization_id = ${org} and campaign_id = ${campaignId} group by status`),
    db.execute(sql`
      select reason, count(*)::int as n from segment_campaign_recipient
      where organization_id = ${org} and campaign_id = ${campaignId} and status = 'omitido' and reason is not null
      group by reason order by n desc`),
    db.execute(sql`
      select count(*) filter (where m.status in ('delivered','read'))::int as entregados,
             count(*) filter (where m.status = 'read')::int as leidos
      from segment_campaign_recipient r
      join automation_queue q on q.organization_id = r.organization_id and q.contact_id = r.contact_id and q.dedupe_key = ${key}
      join lateral (
        select l.metadata->>'messageId' as mid from automation_execution_log l
        where l.organization_id = r.organization_id and l.queue_id = q.id and l.status = 'success'
        order by l.executed_at limit 1
      ) lg on true
      join message m on m.id = lg.mid and m.organization_id = r.organization_id
      where r.organization_id = ${org} and r.campaign_id = ${campaignId} and r.status in ('enviado','convertido')`),
    db.execute(sql`
      select count(*) filter (where response = 'si')::int as si, count(*) filter (where response = 'no')::int as no
      from segment_campaign_recipient
      where organization_id = ${org} and campaign_id = ${campaignId} and status in ('enviado','convertido')`),
    db.execute(sql`
      select
        count(*) filter (where agendo)::int as agendaron,
        count(*) filter (where pago)::int as pagaron,
        count(*) filter (where agendo and response = 'si')::int as agendaron_tras_si
      from (
        select r.response,
          exists (select 1 from booking b where b.organization_id = r.organization_id and b.contact_id = r.contact_id
            and b.kind = 'session' and b.is_test = false and b.status in ('agendada','realizada','pendiente_pago')
            and b.created_at > r.resolved_at and b.created_at <= r.resolved_at + make_interval(days => ${dias})) as agendo,
          exists (select 1 from service_sale s where s.organization_id = r.organization_id and s.contact_id = r.contact_id
            and s.created_at > r.resolved_at and s.created_at <= r.resolved_at + make_interval(days => ${dias})) as pago
        from segment_campaign_recipient r
        where r.organization_id = ${org} and r.campaign_id = ${campaignId} and r.status in ('enviado','convertido') and r.resolved_at is not null
      ) x`),
  ]);

  const porEstado = new Map((estados as unknown as { status: string; n: number }[]).map((e) => [e.status, n(e.n)]));
  const enviados = n(porEstado.get("enviado")) + n(porEstado.get("convertido"));
  const e = (entrega as unknown as { entregados: number; leidos: number }[])[0];
  const r = (resp as unknown as { si: number; no: number }[])[0];
  const v = (conv as unknown as { agendaron: number; pagaron: number; agendaron_tras_si: number }[])[0];
  const si = n(r?.si);
  const no = n(r?.no);

  return {
    audiencia: { coinciden: n(audiencia.coinciden), listos: n(audiencia.listos), excluidos: n(audiencia.excluidos) },
    omitidos: (motivos as unknown as { reason: string; n: number }[]).map((m) => ({ motivo: m.reason, texto: motivoOmisionTexto(m.reason), cantidad: n(m.n) })),
    encolados: n(porEstado.get("encolado")),
    enviados,
    entregados: n(e?.entregados),
    leidos: n(e?.leidos),
    fallidos: n(porEstado.get("fallido")),
    respuestas: { si, no, sinRespuesta: Math.max(0, enviados - si - no) },
    conversion: { agendaron: n(v?.agendaron), pagaron: n(v?.pagaron), agendaronTrasSi: n(v?.agendaron_tras_si) },
  };
}
