import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { consentChange, type ConsentColumns, type ConsentInput, type ConsentSource } from "@/lib/whatsapp-consent";

/**
 * «Aceptó recibir WhatsApp»: la única puerta que lo escribe. Lo registra una PERSONA (su id queda como quien lo
 * registró); nada lo marca solo. Volver a guardarlo igual no reescribe la fecha.
 */

type Tx = Pick<ReturnType<typeof getDb>, "select" | "update">;

/** Columnas para un contacto NUEVO (sin consentimiento si no se marcó). */
export function consentColumnsForNew(input: ConsentInput | undefined, userId: string | null, now = new Date()): Partial<ConsentColumns> {
  if (!input?.accepted) return {};
  return consentChange(input, { at: null, source: null, by: null }, userId, now) ?? {};
}

/** Aplica el cambio a un contacto existente. `onlyGrant` = nunca lo quita (Caja, carga masiva). */
export async function applyConsent(
  organizationId: string,
  contactId: string,
  input: ConsentInput,
  userId: string | null,
  opts: { now?: Date; onlyGrant?: boolean; db?: Tx } = {}
): Promise<boolean> {
  if (opts.onlyGrant && !input.accepted) return false;
  const db = opts.db ?? getDb();
  const c = schema.contact;
  const [row] = await db
    .select({ at: c.whatsappConsentAt, source: c.whatsappConsentSource, by: c.whatsappConsentBy })
    .from(c)
    .where(scoped(c.organizationId, organizationId, eq(c.id, contactId)))
    .limit(1);
  if (!row) return false;
  const change = consentChange(input, { at: row.at, source: row.source as ConsentSource | null, by: row.by }, userId, opts.now ?? new Date());
  if (!change) return false;
  await db.update(c).set(change).where(scoped(c.organizationId, organizationId, eq(c.id, contactId)));
  return true;
}
