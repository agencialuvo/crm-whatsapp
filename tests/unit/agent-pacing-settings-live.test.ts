import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Ritmo del agente contra PostgreSQL REAL (`pnpm test:db`): guardar desde Ajustes se nota al instante en
 * `loadAgentPacing` (la caché del negocio se limpia), `null` vuelve al entorno, la base rechaza un valor fuera de
 * rango aunque alguien se salte la ruta, y un negocio no toca el ritmo de otro. Crea y borra sus organizaciones.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("ritmo del agente desde Ajustes (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let profile: typeof import("@/server/ai/agent-profile");
  let pacing: typeof import("@/server/ai/pacing");

  const tag = Date.now().toString(36);
  const A = `org_pace_a_${tag}`;
  const B = `org_pace_b_${tag}`;

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    profile = await import("@/server/ai/agent-profile");
    pacing = await import("@/server/ai/pacing");
    await db.insert(schema.organization).values([
      { id: A, name: `Ritmo A ${tag}`, slug: `pace-a-${tag}` },
      { id: B, name: `Ritmo B ${tag}`, slug: `pace-b-${tag}` },
    ]);
    await db.insert(schema.agentProfile).values([
      { id: `ap_pace_a_${tag}`, organizationId: A },
      { id: `ap_pace_b_${tag}`, organizationId: B, replyCoalesceMs: 9000 },
    ]);
    pacing.clearAgentPacingCache();
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, A));
    await db.delete(schema.organization).where(eq(schema.organization.id, B));
  });

  it("sin valores: todo por defecto, y la pantalla recibe los del entorno", async () => {
    const s = await profile.getAgentPacingSettings(A);
    expect(s?.pacing).toEqual({ replyCoalesceMs: null, replyPartPauseMs: null, typingIndicator: null });
    expect(s?.pacingDefaults).toEqual(await pacing.loadAgentPacing(A));
    expect(await profile.getAgentPacingSettings(`org_no_existe_${tag}`)).toBeNull();
  });

  it("guardar se nota al instante en loadAgentPacing (sin esperar los 30 s de caché)", async () => {
    const env = pacing.pacingEnv();
    // Calienta la caché con los valores por defecto.
    expect((await pacing.loadAgentPacing(A)).coalesceMs).toBe(env.AGENT_COALESCE_MS);
    expect(await profile.updateAgentProfile(A, { replyCoalesceMs: 2500, replyPartPauseMs: 1500, typingIndicator: true })).toBe(true);
    expect(await pacing.loadAgentPacing(A)).toEqual({ coalesceMs: 2500, partPauseMs: 1500, typingIndicator: true });
    expect((await profile.getAgentPacingSettings(A))?.pacing).toEqual({
      replyCoalesceMs: 2500,
      replyPartPauseMs: 1500,
      typingIndicator: true,
    });
  });

  it("parcial: un campo no toca los otros; null vuelve al entorno", async () => {
    await profile.updateAgentProfile(A, { replyPartPauseMs: null });
    const env = pacing.pacingEnv();
    expect(await pacing.loadAgentPacing(A)).toEqual({
      coalesceMs: 2500,
      partPauseMs: env.AGENT_PART_PAUSE_MS ?? 0,
      typingIndicator: true,
    });
    await profile.updateAgentProfile(A, { replyCoalesceMs: null, typingIndicator: null });
    const { resolveAgentPacing } = await import("@/lib/agent/pacing");
    expect(await pacing.loadAgentPacing(A)).toEqual(resolveAgentPacing(null, pacing.pacingEnv()));
  });

  it("cambiar el comportamiento no toca el ritmo guardado", async () => {
    await profile.updateAgentProfile(A, { replyCoalesceMs: 4000 });
    await profile.updateAgentProfile(A, { name: "Asistente Nuevo" });
    const [row] = await db.select().from(schema.agentProfile).where(eq(schema.agentProfile.organizationId, A));
    expect(row).toMatchObject({ name: "Asistente Nuevo", replyCoalesceMs: 4000 });
  });

  it("la base rechaza fuera de rango aunque se salte la ruta (y no guarda)", async () => {
    await expect(profile.updateAgentProfile(A, { replyCoalesceMs: 20001 })).rejects.toBeTruthy();
    await expect(profile.updateAgentProfile(A, { replyPartPauseMs: 5001 })).rejects.toBeTruthy();
    await expect(profile.updateAgentProfile(A, { replyPartPauseMs: -1 })).rejects.toBeTruthy();
    const [row] = await db.select().from(schema.agentProfile).where(eq(schema.agentProfile.organizationId, A));
    expect(row).toMatchObject({ replyCoalesceMs: 4000, replyPartPauseMs: null });
  });

  it("aislamiento: lo de un negocio no toca el ritmo de otro", async () => {
    await profile.updateAgentProfile(A, { replyCoalesceMs: 1000 });
    pacing.clearAgentPacingCache(B);
    expect((await pacing.loadAgentPacing(B)).coalesceMs).toBe(9000);
    const [rowB] = await db.select().from(schema.agentProfile).where(eq(schema.agentProfile.organizationId, B));
    expect(rowB).toMatchObject({ replyCoalesceMs: 9000, replyPartPauseMs: null, typingIndicator: null });
    // Un negocio sin perfil no se crea ni se toca.
    expect(await profile.updateAgentProfile(`org_no_existe_${tag}`, { replyCoalesceMs: 1000 })).toBe(false);
  });
});
