import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Visitas unificadas contra PostgreSQL REAL (`pnpm test:db`): ventas + citas realizadas por día local, el descuento de
 * cumpleaños marca la visita como promocional, el Laboratorio no cuenta y `contactFacts` coincide con el Panel.
 * Crea su propia organización y la borra.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("visitas unificadas (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let visits: typeof import("@/server/business/visits");
  let actions: typeof import("@/server/automation/actions");

  const tag = Date.now().toString(36);
  const ORG = `org_vc_${tag}`;
  const SERVICE = `svc_vc_${tag}`;
  const TZ = "America/Lima";
  const NOW = new Date("2026-06-20T15:00:00Z"); // 10:00 en Lima
  const before = new Date("2026-07-01T00:00:00Z");
  const ids = { real: `ct_vc_real${tag}`, lab: `ct_vc_lab${tag}`, mixed: `ct_vc_mix${tag}` };

  const contact = (id: string, name: string) =>
    db.insert(schema.contact).values({ id, organizationId: ORG, waIdentity: `wa-${name}-${tag}`, name });
  /** Una venta cobrada el `day` a las 23:30 hora de Lima (ya es el día siguiente en UTC: prueba la zona). */
  const sale = (n: string, contactId: string, day: string, over: Record<string, unknown> = {}) =>
    db.insert(schema.serviceSale).values({
      id: `sls_vc_${n}${tag}`,
      organizationId: ORG,
      contactId,
      customerName: "Cliente",
      serviceId: SERVICE,
      amountCents: 10_000,
      staffCommissionCents: 0,
      businessNetCents: 10_000,
      paymentMethod: "efectivo",
      createdAt: new Date(`${day}T23:30:00-05:00`),
      ...over,
    } as never);
  const booking = (n: string, contactId: string, at: string, over: Record<string, unknown> = {}) =>
    db.insert(schema.booking).values({
      id: `bk_vc_${n}${tag}`,
      organizationId: ORG,
      kind: "session",
      status: "realizada",
      source: "manual",
      contactId,
      scheduledAt: new Date(at),
      durationMinutes: 30,
      connector: "enlace-fijo",
      ...over,
    } as never);

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    visits = await import("@/server/business/visits");
    actions = await import("@/server/automation/actions");
    await db.insert(schema.organization).values({ id: ORG, name: `Visitas ${tag}`, slug: `vc-${tag}` });
    await db.insert(schema.service).values({ id: SERVICE, organizationId: ORG, name: "Corte", priceCents: 10_000 });
    await contact(ids.real, "Real");
    await contact(ids.lab, "Lab");
    await contact(ids.mixed, "Mixto");
    // Lab: solo conversaciones de prueba. Mixto: una de prueba y una real → NO es del Laboratorio.
    await db.insert(schema.conversation).values({ id: `cv_vc_lab${tag}`, organizationId: ORG, contactId: ids.lab, isTest: true });
    await db.insert(schema.conversation).values({ id: `cv_vc_m1${tag}`, organizationId: ORG, contactId: ids.mixed, isTest: true });
    await db.insert(schema.conversation).values({ id: `cv_vc_m2${tag}`, organizationId: ORG, contactId: ids.mixed, isTest: false });

    // Real: venta el 1 y el 11 (con cita realizada el 11: una sola visita), cumpleaños el 21, cita de prueba el 25 (no cuenta).
    await sale("r1", ids.real, "2026-06-01");
    await sale("r2", ids.real, "2026-06-11");
    await booking("r2b", ids.real, "2026-06-11T20:00:00Z");
    await sale("r3", ids.real, "2026-06-15", { birthdayDiscount: true });
    await booking("r4", ids.real, "2026-06-18T20:00:00Z", { isTest: true });
    await booking("r5", ids.real, "2026-06-19T20:00:00Z", { status: "cancelada" });
    await booking("r6", ids.real, "2026-06-25T20:00:00Z"); // futura: no cuenta aún
    // Lab: ventas y citas que no deben contar.
    await sale("l1", ids.lab, "2026-06-02");
    await booking("l2", ids.lab, "2026-06-05T20:00:00Z");
    // Mixto: sí cuenta (tiene una conversación real).
    await sale("m1", ids.mixed, "2026-06-03");
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.booking).where(eq(schema.booking.organizationId, ORG));
    await db.delete(schema.serviceSale).where(eq(schema.serviceSale.organizationId, ORG));
    await db.delete(schema.conversation).where(eq(schema.conversation.organizationId, ORG));
    await db.delete(schema.contact).where(eq(schema.contact.organizationId, ORG));
    await db.delete(schema.service).where(eq(schema.service.organizationId, ORG));
    await db.delete(schema.organization).where(eq(schema.organization.id, ORG));
  });

  it("un contacto: ventas + citas realizadas por día local; el Laboratorio, las canceladas y las futuras no cuentan", async () => {
    const days = await visits.loadContactVisitDays(ORG, ids.real, TZ, NOW);
    // 06-01 normal · 06-11 (venta + cita = UNA visita) · 06-15 con descuento de cumpleaños (promocional).
    expect(days).toEqual([
      { day: "2026-06-01", promo: false },
      { day: "2026-06-11", promo: false },
      { day: "2026-06-15", promo: true },
    ]);
  });

  it("un contacto del Laboratorio no tiene visitas; uno con conversación real y de prueba sí", async () => {
    expect(await visits.loadContactVisitDays(ORG, ids.lab, TZ, NOW)).toEqual([]);
    expect(await visits.loadContactVisitDays(ORG, ids.mixed, TZ, NOW)).toEqual([{ day: "2026-06-03", promo: false }]);
  });

  it("el Panel recibe la misma base: solo clientes con 2+ visitas, con los días promocionales aparte", async () => {
    const clients = await visits.loadCycleClients(ORG, { timezone: TZ, before, now: NOW });
    expect(clients.map((c) => c.id)).toEqual([ids.real]);
    expect(clients[0]).toMatchObject({ days: ["2026-06-01", "2026-06-11"], promoDays: ["2026-06-15"] });
  });

  it("contactFacts usa la misma definición: visitas = días y «sin venir» en días de calendario del negocio", async () => {
    const f = await actions.contactFacts(ORG, ids.real, NOW);
    expect(f.visitCount).toBe(3);
    expect(f.daysSinceLastVisit).toBe(5); // última 06-15 → hoy (Lima) 06-20
    const lab = await actions.contactFacts(ORG, ids.lab, NOW);
    expect(lab.visitCount).toBe(0);
    expect(lab.daysSinceLastVisit).toBeNull();
  });

  it("organizaciones distintas no se mezclan", async () => {
    expect(await visits.loadContactVisitDays(`otra_${tag}`, ids.real, TZ, NOW)).toEqual([]);
  });
});
