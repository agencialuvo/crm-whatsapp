import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { normalizeActionMap, type ServiceAction } from "@/lib/business-page";
import { parseOrgMetadata } from "@/server/business-profile";

/**
 * Modalidad de acción de cada servicio («Agendar cita» o «Por WhatsApp»). Vive en `organization.metadata`
 * (`serviceActions`, id → acción) y SIN migración: un servicio sin entrada se comporta como «Agendar cita», así que
 * todo lo creado antes sigue igual. Siempre por la organización de la sesión.
 */
export const SERVICE_ACTIONS_KEY = "serviceActions";

export async function loadServiceActions(organizationId: string): Promise<Record<string, ServiceAction>> {
  const [org] = await getDb().select({ metadata: schema.organization.metadata }).from(schema.organization).where(eq(schema.organization.id, organizationId)).limit(1);
  return normalizeActionMap(parseOrgMetadata(org?.metadata ?? null)[SERVICE_ACTIONS_KEY]);
}

/** Fija la modalidad de un servicio de ESTA organización (`book` = el valor por defecto: se quita la entrada). */
export async function setServiceAction(organizationId: string, serviceId: string, action: ServiceAction): Promise<void> {
  const db = getDb();
  const [org] = await db.select({ metadata: schema.organization.metadata }).from(schema.organization).where(eq(schema.organization.id, organizationId)).limit(1);
  const meta = parseOrgMetadata(org?.metadata ?? null);
  const map = normalizeActionMap(meta[SERVICE_ACTIONS_KEY]);
  if (action === "book") delete map[serviceId];
  else map[serviceId] = action;
  if (Object.keys(map).length > 0) meta[SERVICE_ACTIONS_KEY] = map;
  else delete meta[SERVICE_ACTIONS_KEY];
  await db.update(schema.organization).set({ metadata: JSON.stringify(meta) }).where(eq(schema.organization.id, organizationId));
}
