import { and, asc, eq, gte, isNotNull, ne } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import type { CatalogIndexItem } from "@/lib/agent/catalog-index";
import { MEDIA_WINDOW_MS, pickGalleryMedia, type GalleryPick } from "@/lib/agent/gallery-send";
import type { Pacer } from "@/lib/agent/pacing";
import { SendError, sendLibraryMedia } from "@/server/inbox/send";
import { nombreDeEnvio, resolverEnvio } from "@/server/medios/envio";
import { validateOutgoing } from "@/server/whatsapp/media";

/**
 * Acción `send_media` del agente: envía medios de la galería de UN servicio u oferta del índice del turno.
 *
 * - Qué medios: los de la galería de ESE ítem (y de esta organización), en su orden, listos y que WhatsApp acepta
 *   ahora; sin repetir lo que el agente ya le envió a esta conversación en 24 h; con los topes de 3 por turno y 10
 *   por conversación en 24 h (`pickGalleryMedia`).
 * - Conversación real: por `sendLibraryMedia` con origen `ai` (caché del `media_id`, ventana de 24 h, registro
 *   antes de llamar al canal). Ventana cerrada → se corta y el pipeline traspasa; otro fallo de un medio se registra
 *   y se sigue con el siguiente (el turno no se cae).
 * - Laboratorio: NUNCA toca la API. Registra el mensaje de imagen o video enlazado al medio de la biblioteca (sin
 *   copiar el archivo), igual que un envío real.
 */

type Conversation = typeof schema.conversation.$inferSelect;

export type GallerySendResult = {
  sent: number;
  /**
   * `window_closed` = la ventana de 24 h se cerró: quien llama traspasa.
   * `cut` (A4) = el turno dejó de estar vigente a mitad de la galería (una persona contestó, el número pasó a
   * ignorado…): se enviaron `sent` medios, el resto se descarta y NO se traspasa ni se rellena con otro mensaje.
   */
  outcome: "ok" | "window_closed" | "cut";
  /** Por qué no se envió nada (si no se envió nada). */
  reason: Exclude<GalleryPick["reason"], null> | "all_failed" | null;
};

/** La galería del ítem, en orden, con si se puede enviar ahora. Siempre acotada a la organización. */
async function galleryForSend(organizationId: string, item: Pick<CatalogIndexItem, "kind" | "id">) {
  const m = schema.mediaLibraryItem;
  const link = item.kind === "service" ? schema.serviceMedia : schema.comboMedia;
  const itemCol = item.kind === "service" ? schema.serviceMedia.serviceId : schema.comboMedia.comboId;
  const rows = await getDb()
    .select({ media: m })
    .from(link)
    .innerJoin(m, and(eq(m.id, link.mediaId), eq(m.organizationId, link.organizationId)))
    .where(scoped(link.organizationId, organizationId, eq(itemCol, item.id)))
    .orderBy(asc(link.sortOrder));
  return rows.map((r) => r.media);
}

/** Lo que el agente ya envió a esta conversación en la ventana: cuántos medios y cuáles de la biblioteca. */
async function sentByAgent(organizationId: string, conversationId: string, since: Date) {
  const msg = schema.message;
  const rows = await getDb()
    .select({ libraryItemId: schema.mediaAsset.libraryItemId })
    .from(msg)
    .innerJoin(schema.mediaAsset, eq(schema.mediaAsset.id, msg.mediaAssetId))
    .where(
      scoped(
        msg.organizationId,
        organizationId,
        and(
          eq(msg.conversationId, conversationId),
          eq(msg.direction, "out"),
          eq(msg.origin, "ai"),
          isNotNull(msg.mediaAssetId),
          ne(msg.status, "failed"),
          gte(msg.createdAt, since)
        )
      )
    );
  return {
    count: rows.length,
    ids: new Set(rows.map((r) => r.libraryItemId).filter((id): id is string => !!id)),
  };
}

/** Laboratorio: el mensaje del medio, registrado como si se hubiera enviado. Jamás toca la API (FR-031). */
async function persistTestMedia(conversation: Conversation, media: typeof schema.mediaLibraryItem.$inferSelect) {
  const envio = resolverEnvio(media);
  if (!envio.ok) return false;
  const kind = validateOutgoing(envio.mimeType, envio.sizeBytes);
  const db = getDb();
  const assetId = newId("mediaAsset");
  await db.insert(schema.mediaAsset).values({
    id: assetId,
    organizationId: conversation.organizationId,
    kind,
    mimeType: envio.mimeType,
    fileName: nombreDeEnvio(media.name, envio.mimeType),
    fileSize: envio.sizeBytes,
    caption: null,
    storagePath: null,
    libraryItemId: media.id,
    fetchStatus: "available",
  });
  await db.insert(schema.message).values({
    id: newId("message"),
    organizationId: conversation.organizationId,
    conversationId: conversation.id,
    direction: "out",
    type: kind,
    text: null,
    mediaAssetId: assetId,
    status: "sent",
    aiGenerated: true,
    origin: "ai",
  });
  await db
    .update(schema.conversation)
    .set({ lastMessageAt: new Date(), updatedAt: new Date() })
    .where(scoped(schema.conversation.organizationId, conversation.organizationId, eq(schema.conversation.id, conversation.id)));
  return true;
}

export async function sendGalleryMedia(input: {
  conversation: Conversation;
  item: Pick<CatalogIndexItem, "kind" | "id" | "name">;
  count?: number | null;
  /** El ritmo del turno: espera antes de cada envío salvo el primero del turno. */
  pacer: Pacer;
  now?: Date;
}): Promise<GallerySendResult> {
  const { conversation, item } = input;
  const organizationId = conversation.organizationId;
  const now = input.now ?? new Date();
  const gallery = await galleryForSend(organizationId, item);
  const history = await sentByAgent(organizationId, conversation.id, new Date(now.getTime() - MEDIA_WINDOW_MS));
  const pick = pickGalleryMedia({
    gallery: gallery.map((g) => ({ mediaId: g.id, sendable: g.status === "ready" && resolverEnvio(g).ok })),
    count: input.count,
    alreadySent: history.ids,
    sentInWindow: history.count,
  });
  if (pick.reason) return { sent: 0, outcome: "ok", reason: pick.reason };

  const byId = new Map(gallery.map((g) => [g.id, g]));
  let sent = 0;
  for (const mediaId of pick.mediaIds) {
    const media = byId.get(mediaId)!;
    // A4 — Entre medios se revisa la vigencia (el primero lo cubre la revalidación previa al envío).
    if (!(await input.pacer({ revisarSiempre: true }))) return { sent, outcome: "cut", reason: null };
    if (conversation.isTest) {
      if (await persistTestMedia(conversation, media)) sent += 1;
      continue;
    }
    try {
      await sendLibraryMedia({ conversationId: conversation.id, organizationId, mediaId, origen: "ai" });
      sent += 1;
    } catch (err) {
      if (err instanceof SendError && err.code === "window_closed") {
        return { sent, outcome: "window_closed", reason: sent === 0 ? "all_failed" : null };
      }
      console.error(
        `[agente] no se pudo enviar el medio ${mediaId} de «${item.name}» en ${conversation.id}:`,
        err instanceof Error ? err.message : err
      );
    }
  }
  return { sent, outcome: "ok", reason: sent === 0 ? "all_failed" : null };
}
