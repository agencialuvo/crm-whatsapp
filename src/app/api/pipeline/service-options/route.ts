import { asc, eq } from "drizzle-orm";
import { withAuth } from "@/lib/api";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";

export const dynamic = "force-dynamic";

/** Servicios y ofertas del negocio para el filtro «Servicio» del tablero (solo nombre e id; cualquier rol). */
export const GET = withAuth(async (session) => {
  const db = getDb();
  const [services, combos] = await Promise.all([
    db
      .select({ id: schema.service.id, name: schema.service.name })
      .from(schema.service)
      .where(scoped(schema.service.organizationId, session.organizationId))
      .orderBy(asc(schema.service.name)),
    db
      .select({ id: schema.combo.id, name: schema.combo.name })
      .from(schema.combo)
      .where(scoped(schema.combo.organizationId, session.organizationId, eq(schema.combo.active, true)))
      .orderBy(asc(schema.combo.name)),
  ]);
  return Response.json({
    options: [
      ...services.map((s) => ({ id: s.id, name: s.name })),
      ...combos.map((c) => ({ id: c.id, name: `${c.name} (oferta)` })),
    ],
  });
});
