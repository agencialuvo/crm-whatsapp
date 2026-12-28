import { count, eq } from "drizzle-orm";
import { z } from "zod";
import { canConfigure } from "@/lib/auth/roles";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  getContactById,
  getContactStage,
  serializeContact,
} from "@/server/contacts";
import { tagsOfContact } from "@/server/tags/store";
import { upsertFicha } from "@/server/bot/ficha";
import { pauseConversations } from "@/server/contacts-import";
import { applyOptOut, clearOptOut } from "@/server/automation/opt-out";
import { cuentaComoAnuncio } from "@/lib/anuncios";
import { consentSourceSchema } from "@/lib/contact-consent";
import {
  anuncioDelContacto,
  repararImagenSiFalta,
} from "@/server/attribution/store";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  const contact = await getContactById(session.organizationId, id);
  if (!contact) return apiError(404, "not_found", "Contacto no encontrado");
  const [stageRow, anuncio, [sales], tags] = await Promise.all([
    getContactStage(session.organizationId, id),
    anuncioDelContacto(session.organizationId, id),
    // Cuántas ventas tiene en Caja: la Bandeja lo usa para advertir antes de borrarlo.
    getDb()
      .select({ n: count() })
      .from(schema.serviceSale)
      .where(
        scoped(
          schema.serviceSale.organizationId,
          session.organizationId,
          eq(schema.serviceSale.contactId, id)
        )
      ),
    tagsOfContact(session.organizationId, id),
  ]);
  // 018 — Sin imagen todavía: se reintenta en segundo plano y llega por SSE.
  if (anuncio && !anuncio.imageAssetId) {
    repararImagenSiFalta(session.organizationId, id);
  }
  return Response.json({
    contact: serializeContact(contact, null, null, cuentaComoAnuncio(anuncio)),
    // 018 — de qué anuncio llegó, o null si escribió por su cuenta.
    anuncio,
    stage: stageRow
      ? {
          id: stageRow.stage.id,
          name: stageRow.stage.name,
          position: stageRow.stage.position,
          kind: stageRow.stage.kind,
        }
      : null,
    lead: stageRow ? { id: stageRow.lead.id } : null,
    salesCount: sales?.n ?? 0,
    tags,
  });
});

const patchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  notes: z.string().max(4000).nullable().optional(),
  /** 027 — El agente no le responde a esta persona; se lleva a su conversación. */
  aiPaused: z.boolean().optional(),
  /** 037 — Baja de mensajes automáticos: `true` la marca (y cancela sus ejecuciones vivas), `false` la levanta. */
  optedOut: z.boolean().optional(),
  /**
   * Segmentos (Paso 3) — El permiso para promociones: cómo aceptó recibir mensajes de WhatsApp (`null` lo retira). Solo
   * dueño/administrador: es una afirmación del negocio sobre la persona, no una nota más.
   */
  whatsappConsent: consentSourceSchema.nullable().optional(),
  archived: z.boolean().optional(),
  /**
   * Parche de la ficha: solo las claves que cambian. `null` borra una clave.
   * No es un reemplazo — el agente sigue escribiendo mientras el dueño
   * corrige, y mandar la ficha entera haría que el último en guardar le
   * borrara lo recién descubierto al otro.
   */
  ficha: z.record(z.unknown()).optional(),
});

export const PATCH = withAuth(async (session, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  const body = await parseBody(req, patchSchema);
  if (!body.ok) return body.response;

  // Antes de escribir NADA: un rechazo no debe dejar la ficha a medias.
  if (body.data.whatsappConsent !== undefined && !canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el dueño o un administrador puede registrar el permiso de WhatsApp");
  }

  // La ficha va por su propia puerta —la MISMA que usa el cerebro externo en
  // `PUT /api/bot/ficha`— para heredar el merge y las cotas. Escribirla aquí
  // con un `set` plano sería un segundo camino con otras reglas.
  if (body.data.ficha !== undefined) {
    const res = await upsertFicha({
      organizationId: session.organizationId,
      contactId: id,
      ficha: body.data.ficha,
    });
    if (!res) return apiError(404, "not_found", "Contacto no encontrado");
  }

  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (body.data.name !== undefined) {
    set.name = body.data.name;
    // Lo escribio una persona: a partir de aqui WhatsApp ya no lo pisa (#51).
    set.nameSource = "manual";
  }
  if (body.data.notes !== undefined) set.notes = body.data.notes;
  if (body.data.archived !== undefined) {
    set.archivedAt = body.data.archived ? new Date() : null;
  }
  if (body.data.aiPaused !== undefined) set.aiPaused = body.data.aiPaused;
  if (body.data.whatsappConsent !== undefined) {
    const dio = body.data.whatsappConsent;
    set.whatsappConsentAt = dio ? new Date() : null;
    set.whatsappConsentSource = dio;
    set.whatsappConsentBy = dio ? session.userId : null;
  }

  const db = getDb();
  const updated = await db
    .update(schema.contact)
    .set(set)
    .where(
      scoped(
        schema.contact.organizationId,
        session.organizationId,
        eq(schema.contact.id, id)
      )
    )
    .returning();
  if (!updated[0]) return apiError(404, "not_found", "Contacto no encontrado");
  // 027: la pausa se lleva a la conversación que ya exista; sin esto no
  // tendría efecto hasta que naciera otra.
  if (body.data.aiPaused !== undefined) {
    await pauseConversations(session.organizationId, [id], body.data.aiPaused);
  }
  // 037: la baja manual usa el MISMO camino que la palabra clave (marca + cancela las ejecuciones vivas).
  let contactRow = updated[0];
  if (body.data.optedOut !== undefined) {
    if (body.data.optedOut) await applyOptOut({ organizationId: session.organizationId, contactId: id, source: "manual" });
    else await clearOptOut(session.organizationId, id);
    contactRow = (await getContactById(session.organizationId, id)) ?? contactRow;
  }
  const anuncio = await anuncioDelContacto(session.organizationId, id);
  return Response.json({
    contact: serializeContact(contactRow, null, null, cuentaComoAnuncio(anuncio)),
  });
});
