import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";

/** Lo mínimo que se necesita para leer: la base o una transacción (la reserva lee DENTRO de su candado). */
type Reader = Pick<ReturnType<typeof getDb>, "select">;

/**
 * Etapa 2.2 — Cuánto dura el servicio u oferta de la cita según el catálogo (`null` si no tiene duración propia
 * o no se pidió ninguno). Es LA regla de duración de toda la agenda: la usan el cálculo de huecos (ofrecer), la
 * re-validación al reservar (`findSlot`) y la creación de la cita, así nunca se ofrece con una duración y se
 * reserva con otra. No valida si está activo: una cita que ya existe se puede mover aunque su servicio ya no se
 * ofrezca (eso lo exige solo quien crea una cita NUEVA).
 */
export async function itemDurationMinutes(
  db: Reader,
  organizationId: string,
  item: { serviceId?: string | null; comboId?: string | null }
): Promise<number | null> {
  if (!item.serviceId && !item.comboId) return null;
  const rows = item.serviceId
    ? await db
        .select({ minutes: schema.service.durationMinutes })
        .from(schema.service)
        .where(scoped(schema.service.organizationId, organizationId, eq(schema.service.id, item.serviceId)))
        .limit(1)
    : await db
        .select({ minutes: schema.combo.durationMinutes })
        .from(schema.combo)
        .where(scoped(schema.combo.organizationId, organizationId, eq(schema.combo.id, item.comboId!)))
        .limit(1);
  const minutes = rows[0]?.minutes;
  return minutes && minutes > 0 ? minutes : null;
}
