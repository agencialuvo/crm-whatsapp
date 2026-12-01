import { sql } from "drizzle-orm";
import { schema } from "@/lib/db";
import { ARCHIVED_SERVICE_ID, ARCHIVED_SERVICE_LABEL } from "@/lib/salon/service-label";

/**
 * Las constantes van como LITERALES (son nuestras, no del usuario): con parámetros (`$1`, `$5`…) Postgres no
 * reconoce que la expresión del `select` es la misma del `group by`.
 */
const LABEL = sql.raw(`'${ARCHIVED_SERVICE_LABEL}'`);
const GROUP_ID = sql.raw(`'${ARCHIVED_SERVICE_ID}'`);

/**
 * 0104 — La misma regla de `serviceDisplayName`, en SQL, para las consultas que cruzan la tabla `service`
 * con un `leftJoin`: archivado → «Servicio sin nombre»; sin servicio (venta de una oferta) → `null`.
 */
export function serviceNameSql() {
  // Función (y no constante): lee el esquema al usarse, no al importarse el módulo.
  return sql<string | null>`case when ${schema.service.deletedAt} is not null then ${LABEL} else ${schema.service.name} end`;
}

/**
 * Para AGRUPAR (ranking del Panel): todos los archivados caen en un solo id, así no salen varias filas
 * idénticas de «Servicio sin nombre». `serviceIdColumn` es la columna del ítem o la venta.
 */
export function groupedServiceIdSql(serviceIdColumn: typeof schema.serviceSaleItem.serviceId) {
  return sql<
    string | null
  >`case when ${schema.service.deletedAt} is not null then ${GROUP_ID} else ${serviceIdColumn} end`;
}
