import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Ingesta contra PostgreSQL REAL (`pnpm test:db`; se salta sin `RUN_DB_TESTS`):
 *  1. Un entrante TARDÍO (timestamp más viejo) no retrocede `lastInboundAt` ni `lastMessageAt`, pero sí cuenta como no leído.
 *  2. Un duplicado no suma no leídos ni cambia las marcas.
 *  3. Con `diferir`, el mensaje queda guardado y la conversación actualizada ANTES de ejecutar los seguimientos,
 *     que se entregan a quien llama (lead, baja, espera de respuesta, agente) y no corren en línea.
 * Crea una organización temporal y la borra al terminar.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("Ingesta: marcas monótonas y seguimientos diferidos contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let ingest: typeof import("@/server/inbox/ingest");

  const uid = Date.now().toString(36);
  const org = `org_imo${uid}`;
  let seq = 0;

  const ident = (phone: string) => ({ identity: phone, phone, waUserId: null, profileName: "Cliente" });
  const nuevoTelefono = () => `52155577${String(seq++).padStart(4, "0")}`;

  async function conversacionDe(phone: string) {
    const [contact] = await db.select().from(schema.contact).where(and(eq(schema.contact.organizationId, org), eq(schema.contact.waIdentity, phone)));
    const [conv] = await db.select().from(schema.conversation).where(eq(schema.conversation.contactId, contact!.id));
    return conv!;
  }

  beforeAll(async () => {
    ({ eq, and } = await import("drizzle-orm"));
    const l = await import("@/lib/db");
    db = l.getDb();
    schema = l.schema;
    ingest = await import("@/server/inbox/ingest");
    await db.insert(schema.organization).values({ id: org, name: `Org Marcas ${uid}`, createdAt: new Date() });
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    // contact → conversation → message en cascada.
    await db.delete(schema.contact).where(eq(schema.contact.organizationId, org));
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  }, 60_000);

  it("1. un entrante tardío no retrocede las marcas pero sí suma no leídos", async () => {
    const phone = nuevoTelefono();
    const ahora = Math.floor(Date.now() / 1000) - 60;
    await ingest.ingestInboundMessage({ organizationId: org, identity: ident(phone), waMessageId: `wamid.imo${uid}a${seq}`, type: "text", text: "nuevo", timestamp: String(ahora) });
    const antes = await conversacionDe(phone);
    expect(antes.lastInboundAt!.getTime()).toBe(ahora * 1000);

    // Llega después, pero con una hora ANTERIOR (reintento / fuera de orden).
    await ingest.ingestInboundMessage({ organizationId: org, identity: ident(phone), waMessageId: `wamid.imo${uid}b${seq}`, type: "text", text: "viejo", timestamp: String(ahora - 3600) });
    const despues = await conversacionDe(phone);
    expect(despues.lastInboundAt!.getTime()).toBe(ahora * 1000);
    expect(despues.lastMessageAt!.getTime()).toBe(ahora * 1000);
    expect(despues.unreadCount).toBe(2);

    // Uno MÁS NUEVO sí avanza.
    await ingest.ingestInboundMessage({ organizationId: org, identity: ident(phone), waMessageId: `wamid.imo${uid}c${seq}`, type: "text", text: "más nuevo", timestamp: String(ahora + 30) });
    const avanzo = await conversacionDe(phone);
    expect(avanzo.lastInboundAt!.getTime()).toBe((ahora + 30) * 1000);
    expect(avanzo.lastMessageAt!.getTime()).toBe((ahora + 30) * 1000);
  });

  it("2. un duplicado no suma no leídos ni mueve las marcas", async () => {
    const phone = nuevoTelefono();
    const ts = Math.floor(Date.now() / 1000) - 120;
    const id = `wamid.imo${uid}dup${seq}`;
    const entrada = { organizationId: org, identity: ident(phone), waMessageId: id, type: "text", text: "hola", timestamp: String(ts) };
    await ingest.ingestInboundMessage(entrada);
    await ingest.ingestInboundMessage(entrada);
    const conv = await conversacionDe(phone);
    expect(conv.unreadCount).toBe(1);
    expect(conv.lastInboundAt!.getTime()).toBe(ts * 1000);
    const filas = await db.select().from(schema.message).where(eq(schema.message.waMessageId, id));
    expect(filas).toHaveLength(1);
  });

  it("3. con `diferir` el mensaje ya está guardado y los seguimientos se entregan sin correr", async () => {
    const phone = nuevoTelefono();
    const ts = Math.floor(Date.now() / 1000) - 30;
    const entregados: string[] = [];
    await ingest.ingestInboundMessage(
      { organizationId: org, identity: ident(phone), waMessageId: `wamid.imo${uid}def${seq}`, type: "text", text: "hola", timestamp: String(ts) },
      { diferir: (s) => entregados.push(s.etiqueta) }
    );
    expect(entregados).toEqual(["actividad del lead", "baja por palabra clave", "respuesta a una espera", "turno del agente"]);
    const conv = await conversacionDe(phone);
    expect(conv.unreadCount).toBe(1);
    expect(conv.lastInboundAt!.getTime()).toBe(ts * 1000);
    // Lo diferido no corrió: el lead de actividad aún no existe.
    const leads = await db.select().from(schema.lead).where(eq(schema.lead.contactId, conv.contactId));
    expect(leads).toHaveLength(0);
  });
});
