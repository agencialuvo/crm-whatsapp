import { eq, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import type { CycleClientInput } from "@/lib/salon/insights";
import { foldVisitDays, habitualItem, type VisitEvent, type VisitItem } from "@/lib/salon/visits";
import { localDay, tzLiteral } from "@/server/business/financial-funnel";

/**
 * Módulo SALON — de dónde salen las VISITAS (definición en `src/lib/salon/visits.ts`). Una sola consulta para el Ciclo de
 * recompra del Panel y para las condiciones de las Automatizaciones (`contactFacts`):
 *   · ventas cobradas en Caja con el cliente identificado (el descuento de cumpleaños marca el día como promocional), y
 *   · citas `realizada` ya pasadas.
 * Siempre por `scoped()`, en el día local del negocio, y sin nada del Laboratorio. Una venta anulada se borra de la base,
 * así que deja de contar sola. El catálogo es de servicios y combos: ese es el único «evento» que existe hoy.
 */

/** Un contacto es del Laboratorio si tiene conversaciones y TODAS son de prueba (los contactos no llevan bandera propia). */
function notLabContact(contactId: SQL | unknown, organizationId: string): SQL {
  return sql`not (
    exists (select 1 from ${schema.conversation} lc where lc.contact_id = ${contactId} and lc.organization_id = ${organizationId} and lc.is_test = true)
    and not exists (select 1 from ${schema.conversation} lr where lr.contact_id = ${contactId} and lr.organization_id = ${organizationId} and lr.is_test = false)
  )`;
}

type VisitRow = { id: string; name: string; phone: string | null; day: string; promo: boolean; item: string | null };

/**
 * Lo atendido ese día como `<llave>|<nombre>` (servicio `s:<id>` u oferta `c:<id>`), o `null` si no se sabe o es «Otro» (el
 * comodín no describe un servicio habitual). Si hubo varios ese día, `max` toma uno de forma estable; la llave nunca lleva `|`.
 */
function itemOf(serviceId: SQL | unknown, comboId: SQL | unknown): SQL<string | null> {
  return sql<string | null>`max(case
    when ${schema.service.isOther} then null
    when ${serviceId} is not null then 's:' || ${serviceId} || '|' || ${schema.service.name}
    when ${comboId} is not null then 'c:' || ${comboId} || '|' || ${schema.combo.name}
  end)`;
}

/** `s:abc|Corte` → `{ key: "s:abc", name: "Corte" }`. */
export function splitItem(item: string | null): { key: string; name: string } | null {
  if (!item) return null;
  const i = item.indexOf("|");
  return i <= 0 ? null : { key: item.slice(0, i), name: item.slice(i + 1) };
}

/** Las visitas por día (ya agrupadas por contacto y día) de las dos fuentes. `before` es exclusivo; nunca pasa de «ahora». */
async function loadVisitRows(
  organizationId: string,
  opts: { timezone: string; before: Date; now: Date; contactId?: string }
): Promise<VisitRow[]> {
  const db = getDb();
  const tz = tzLiteral(opts.timezone);
  const cap = new Date(Math.min(opts.before.getTime(), opts.now.getTime() + 1));
  const s = schema.serviceSale;
  const b = schema.booking;
  const c = schema.contact;

  const sales = await db
    .select({
      id: c.id,
      name: c.name,
      phone: c.phone,
      day: localDay(s.createdAt, tz).as("day"),
      promo: sql<boolean>`bool_and(${s.birthdayDiscount})`,
      item: itemOf(s.serviceId, s.comboId),
    })
    .from(s)
    .innerJoin(c, eq(c.id, s.contactId))
    .leftJoin(b, eq(b.id, s.bookingId))
    .leftJoin(schema.service, eq(schema.service.id, s.serviceId))
    .leftJoin(schema.combo, eq(schema.combo.id, s.comboId))
    .where(
      scoped(
        s.organizationId,
        organizationId,
        isNotNull(s.contactId),
        lt(s.createdAt, cap),
        or(isNull(b.id), eq(b.isTest, false)),
        notLabContact(s.contactId, organizationId),
        opts.contactId ? eq(s.contactId, opts.contactId) : undefined
      )
    )
    .groupBy(c.id, c.name, c.phone, sql`4`);

  const bookings = await db
    .select({
      id: c.id,
      name: c.name,
      phone: c.phone,
      day: localDay(b.scheduledAt, tz).as("day"),
      item: itemOf(b.serviceId, b.comboId),
    })
    .from(b)
    .innerJoin(c, eq(c.id, b.contactId))
    .leftJoin(schema.service, eq(schema.service.id, b.serviceId))
    .leftJoin(schema.combo, eq(schema.combo.id, b.comboId))
    .where(
      scoped(
        b.organizationId,
        organizationId,
        isNotNull(b.contactId),
        eq(b.kind, "session"),
        eq(b.status, "realizada"),
        eq(b.isTest, false),
        lt(b.scheduledAt, cap),
        notLabContact(b.contactId, organizationId),
        opts.contactId ? eq(b.contactId, opts.contactId) : undefined
      )
    )
    .groupBy(c.id, c.name, c.phone, sql`4`);

  return [...sales, ...bookings.map((r) => ({ ...r, promo: false }))];
}

/** Las visitas de TODOS los clientes con 2 o más días de visita, listas para `computeRepurchase`. */
export async function loadCycleClients(
  organizationId: string,
  opts: { timezone: string; before: Date; now?: Date }
): Promise<CycleClientInput[]> {
  const rows = await loadVisitRows(organizationId, { ...opts, now: opts.now ?? new Date() });
  const byContact = new Map<string, { name: string; phone: string | null; events: VisitEvent[]; items: VisitItem[] }>();
  for (const r of rows) {
    const e = byContact.get(r.id) ?? { name: r.name, phone: r.phone, events: [], items: [] };
    e.events.push({ day: r.day, promo: r.promo });
    const it = splitItem(r.item);
    e.items.push({ day: r.day, item: it?.key ?? null, itemName: it?.name ?? null });
    byContact.set(r.id, e);
  }
  const out: CycleClientInput[] = [];
  for (const [id, e] of byContact) {
    const folded = foldVisitDays(e.events);
    if (folded.length < 2) continue;
    out.push({
      id,
      name: e.name,
      phone: e.phone,
      days: folded.filter((v) => !v.promo).map((v) => v.day),
      promoDays: folded.filter((v) => v.promo).map((v) => v.day),
      group: habitualItem(e.items),
    });
  }
  return out;
}

/** Los días de visita de UN contacto (ventas + citas realizadas, hasta ahora). Vacío si es del Laboratorio. */
export async function loadContactVisitDays(
  organizationId: string,
  contactId: string,
  timezone: string,
  now: Date = new Date()
): Promise<{ day: string; promo: boolean }[]> {
  const rows = await loadVisitRows(organizationId, { timezone, before: new Date(now.getTime() + 1), now, contactId });
  return foldVisitDays(rows.map((r) => ({ day: r.day, promo: r.promo })));
}
