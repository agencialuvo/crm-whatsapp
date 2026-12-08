import { eq, gte, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import type { UnstampedSalesPreviewDto } from "@/lib/loyalty";
import { localDay, tzLiteral } from "@/server/business/financial-funnel";
import { businessTimezone } from "@/server/analytics/period";

/**
 * Fidelización — VISTA PREVIA de solo lectura: cuántas ventas cobradas HOY cumplirían las reglas del programa y aun así
 * no tienen sello. Es un diagnóstico: no otorga sellos, no escribe nada y no dispara automatizaciones.
 *
 * Es la misma regla que `noStampReason(...) === null` (`src/lib/loyalty.ts`) llevada a SQL para no traer ventas a memoria:
 *   · programa encendido y monto ≥ mínimo vigente;
 *   · con cliente identificado (`contact_id`), sin descuento de cumpleaños y sin canje de premio en esa venta;
 *   · sin ningún movimiento `earned` ligado a la venta;
 *   · nada del Laboratorio: ni la cita de prueba (`booking.is_test`) ni un contacto que solo existe en chats de prueba
 *     (el mismo criterio de `visits.ts`).
 * Todo por `scoped()` (también las subconsultas). Sin rango, mira TODO el historial; con `from`/`to` (AAAA-MM-DD, días
 * del negocio, inclusivos) solo ese rango. Los meses se agrupan en la zona horaria del negocio.
 */

/** Un contacto es del Laboratorio si tiene conversaciones y TODAS son de prueba (los contactos no llevan bandera propia). */
function notLabContact(contactId: unknown, organizationId: string) {
  return sql`not (
    exists (select 1 from ${schema.conversation} lc where lc.contact_id = ${contactId} and lc.organization_id = ${organizationId} and lc.is_test = true)
    and not exists (select 1 from ${schema.conversation} lr where lr.contact_id = ${contactId} and lr.organization_id = ${organizationId} and lr.is_test = false)
  )`;
}

/**
 * La condición SQL de «venta que hoy cumpliría las reglas y no tiene sello» (hay que unir `booking` con LEFT JOIN como
 * `b`). La comparten la vista previa y la regularización: lo que se cuenta es EXACTAMENTE lo que se regulariza.
 */
export function eligibleSalesWhere(
  organizationId: string,
  p: { minAmountCents: number; timezone: string; from?: string | null; to?: string | null }
) {
  const s = schema.serviceSale;
  const b = schema.booking;
  const day = localDay(s.createdAt, tzLiteral(p.timezone));
  return scoped(
    s.organizationId,
    organizationId,
    isNotNull(s.contactId),
    eq(s.birthdayDiscount, false),
    gte(s.amountCents, p.minAmountCents),
    or(isNull(b.id), eq(b.isTest, false)),
    notLabContact(s.contactId, organizationId),
    sql`not exists (select 1 from ${schema.loyaltyTransaction} lt where lt.organization_id = ${organizationId} and lt.sale_id = ${s.id} and lt.type in ('earned', 'redeemed'))`,
    p.from ? sql`${day} >= ${p.from}` : undefined,
    p.to ? sql`${day} <= ${p.to}` : undefined
  );
}

export async function previewUnstampedSales(
  organizationId: string,
  range: { from?: string | null; to?: string | null } = {}
): Promise<UnstampedSalesPreviewDto> {
  const db = getDb();
  const timezone = await businessTimezone(organizationId);
  const tz = tzLiteral(timezone);

  // Reglas de hoy; sin fila valen los valores por defecto (encendido, sin mínimo). Lectura pura: no crea la fila.
  const [settings] = await db
    .select({ enabled: schema.loyaltySettings.enabled, min: schema.loyaltySettings.minStampAmountCents })
    .from(schema.loyaltySettings)
    .where(scoped(schema.loyaltySettings.organizationId, organizationId))
    .limit(1);
  const enabled = settings?.enabled ?? true;
  const minAmountCents = settings?.min ?? 0;

  const base: UnstampedSalesPreviewDto = {
    enabled,
    minAmountCents,
    timezone,
    range: { from: range.from ?? null, to: range.to ?? null },
    totals: { sales: 0, contacts: 0, amountCents: 0, firstDay: null, lastDay: null },
    byMonth: [],
  };
  // Con el programa apagado ninguna venta cumple: no hay nada que diagnosticar.
  if (!enabled) return base;

  const s = schema.serviceSale;
  const b = schema.booking;
  const day = localDay(s.createdAt, tz);
  const where = eligibleSalesWhere(organizationId, { minAmountCents, timezone, ...range });

  const [totals, byMonth] = await Promise.all([
    db
      .select({
        sales: sql<number>`count(*)::int`,
        contacts: sql<number>`count(distinct ${s.contactId})::int`,
        amount: sql<number>`coalesce(sum(${s.amountCents}), 0)::float8`,
        firstDay: sql<string | null>`min(${day})`,
        lastDay: sql<string | null>`max(${day})`,
      })
      .from(s)
      .leftJoin(b, eq(b.id, s.bookingId))
      .where(where),
    db
      .select({
        month: sql<string>`to_char((${s.createdAt} at time zone 'UTC') at time zone ${tz}, 'YYYY-MM')`.as("month"),
        sales: sql<number>`count(*)::int`,
        contacts: sql<number>`count(distinct ${s.contactId})::int`,
        amount: sql<number>`coalesce(sum(${s.amountCents}), 0)::float8`,
      })
      .from(s)
      .leftJoin(b, eq(b.id, s.bookingId))
      .where(where)
      .groupBy(sql`1`)
      .orderBy(sql`1 desc`),
  ]);

  const t = totals[0];
  return {
    ...base,
    totals: {
      sales: t?.sales ?? 0,
      contacts: t?.contacts ?? 0,
      amountCents: t?.amount ?? 0,
      firstDay: t?.firstDay ?? null,
      lastDay: t?.lastDay ?? null,
    },
    byMonth: byMonth.map((r) => ({ month: r.month, sales: r.sales, contacts: r.contacts, amountCents: r.amount })),
  };
}
