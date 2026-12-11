import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/**
 * Marca de tiempo MONÓTONA: `greatest(coalesce(columna, at), at)`.
 *
 * `conversation.last_inbound_at` abre la ventana de 24 h y `last_message_at` ordena la lista de la Bandeja. Un
 * entrante que llega tarde (reintento de Meta, entrega fuera de orden) trae un `timestamp` más viejo que lo ya
 * guardado: con una asignación simple bajaba la conversación en la lista y acortaba la ventana. Con esto solo avanza.
 *
 * `sql.param(at, columna)`: el `Date` crudo dentro de `sql` no lleva el codificador de timestamp del driver.
 */
export function marcaMonotona(columna: AnyPgColumn, at: Date): SQL {
  return sql`greatest(coalesce(${columna}, ${sql.param(at, columna)}), ${sql.param(at, columna)})`;
}
