import { and, asc, eq, gte } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";

/**
 * D6/D2 — Las citas vigentes del contacto (sesiones `agendada` desde ahora, del mismo mundo real/prueba), de la más
 * próxima a la más lejana. Lee con la base o con la transacción que ya tiene el candado de la agenda.
 */
export async function citasDelContacto(
  reader: Pick<ReturnType<typeof getDb>, "select">,
  organizationId: string,
  contactId: string,
  now: Date,
  isTest: boolean
): Promise<(typeof schema.booking.$inferSelect)[]> {
  return reader
    .select()
    .from(schema.booking)
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        and(
          eq(schema.booking.contactId, contactId),
          eq(schema.booking.kind, "session"),
          eq(schema.booking.status, "agendada"),
          eq(schema.booking.isTest, isTest),
          gte(schema.booking.scheduledAt, now)
        )
      )
    )
    .orderBy(asc(schema.booking.scheduledAt));
}

