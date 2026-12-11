import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { schema } from "@/lib/db";
import { marcaMonotona } from "@/server/inbox/marcas";

/**
 * Marcas monótonas de la conversación: un entrante tardío no baja la lista ni acorta la ventana de 24 h.
 * El comportamiento real contra Postgres está en `ingesta-marcas-live.test.ts`.
 */
describe("marcaMonotona", () => {
  const dialect = new PgDialect();

  it("genera greatest(coalesce(columna, valor), valor) con el valor como parámetro", () => {
    const at = new Date("2026-12-01T10:00:00.000Z");
    const q = dialect.sqlToQuery(marcaMonotona(schema.conversation.lastInboundAt, at));
    expect(q.sql).toBe('greatest(coalesce("conversation"."last_inbound_at", $1), $2)');
    expect(q.params).toHaveLength(2);
  });

  it("sirve para lastMessageAt", () => {
    const q = dialect.sqlToQuery(marcaMonotona(schema.conversation.lastMessageAt, new Date(0)));
    expect(q.sql).toContain('"last_message_at"');
    expect(q.sql.startsWith("greatest(")).toBe(true);
  });
});
