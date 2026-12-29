import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { normalizeMx } from "@/lib/meta/client";
import { publish } from "@/server/events/bus";
import { getCredentialsByPhoneNumberId } from "@/server/whatsapp/credentials";
import { ensureAssetAvailable } from "@/server/whatsapp/media";
import type { Channel } from "@/lib/channels";
import type {
  WebhookMediaPayload,
  WebhookMessage,
  WebhookValue,
} from "@/server/inbox/webhook";
import {
  getOrCreateContactByIdentity,
  resolveIdentity,
  type ResolvedIdentity,
} from "@/server/inbox/identity";
import { applyStatusUpdate, reclaimOrphanStatus } from "@/server/inbox/status";
import {
  anuncioDeWhatsapp,
  type AnuncioDeOrigen,
} from "@/server/attribution/referral";
import { registrarAnuncioDeOrigen } from "@/server/attribution/store";
import { onLeadActivity } from "@/server/inbox/lead-activity";
import { marcaMonotona } from "@/server/inbox/marcas";
import { avanzarPorRespuesta } from "@/server/leads/auto-stage";
import { maybeRunAgentTurn } from "@/server/ai/trigger";
import { onInboundOptOut } from "@/server/automation/opt-out";
import { onInboundReply } from "@/server/automation/reply";
import { onInboundCampaignReply } from "@/server/segments/respuestas";

/** Tipos de contenido soportados; el resto se ignora sin error. */
const SUPPORTED_TYPES = new Set([
  "text",
  "image",
  "audio",
  "video",
  "document",
  "sticker",
  "location",
  "contacts",
]);

/** #78 — Respuestas de botón: entran como texto (ver `contenidoEntrante`). */
const BUTTON_REPLY_TYPES = new Set(["button", "interactive"]);

/**
 * #78 — Lo que escribió el cliente, también cuando lo hizo tocando un botón.
 *
 * Cuando el cliente toca un botón de respuesta rápida de una plantilla, Meta
 * manda `type: "button"` con el rótulo en `button.text`; cuando toca un botón
 * o una fila de lista de un mensaje interactivo, `type: "interactive"` con el
 * rótulo en `interactive.button_reply.title` o `interactive.list_reply.title`.
 * Para el negocio eso es un texto del cliente: entra a la bandeja, abre la
 * ventana de 24 h y dispara al agente igual que si lo hubiera tecleado. Se
 * guarda como `text` con el rótulo; el `payload`/`id` del botón no, porque el
 * mensaje no tiene campo para metadatos y el rótulo es lo que el cliente vio y
 * eligió. Devuelve null si la respuesta no trae ni rótulo ni identificador
 * (payload roto): quien llama la descarta con aviso, nunca revienta el webhook.
 */
export function contenidoEntrante(
  msg: WebhookMessage
): { type: string; text: string | null } | null {
  if (msg.type === "button") {
    const rotulo = limpio(msg.button?.text) ?? limpio(msg.button?.payload);
    return rotulo ? { type: "text", text: rotulo } : null;
  }
  if (msg.type === "interactive") {
    const reply = msg.interactive?.button_reply ?? msg.interactive?.list_reply;
    const rotulo = limpio(reply?.title) ?? limpio(reply?.id);
    return rotulo ? { type: "text", text: rotulo } : null;
  }
  return { type: msg.type, text: msg.text?.body ?? null };
}

/**
 * Paso 4 botones — el `id` del botón que tocó el cliente (`button_reply.id` o el `payload` del botón de plantilla),
 * o null si no vino de un botón. No cambia el texto guardado: solo viaja a `onInboundReply` para resolver una espera.
 */
export function botonIdEntrante(msg: WebhookMessage): string | null {
  if (msg.type === "button") return limpio(msg.button?.payload);
  if (msg.type === "interactive") return limpio(msg.interactive?.button_reply?.id);
  return null;
}

function limpio(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() ? valor.trim() : null;
}

/** Tipos con archivo binario en Graph (008). */
const BINARY_MEDIA_TYPES = new Set([
  "image",
  "video",
  "audio",
  "document",
  "sticker",
] as const);

type MediaInput = {
  kind: (typeof schema.mediaAsset.$inferSelect)["kind"];
  waMediaId: string | null;
  mimeType: string | null;
  fileName: string | null;
  caption: string | null;
  payload: unknown;
  fetchStatus: "available" | "pending";
};

/**
 * 008 — Extrae el adjunto de un mensaje del webhook (entrante o echo).
 * Tolerante: payload incompleto → null (el mensaje se conserva sin adjunto).
 */
export function mediaInputFrom(msg: WebhookMessage): MediaInput | null {
  if (msg.type === "location" && msg.location) {
    const { latitude, longitude } = msg.location;
    if (typeof latitude !== "number" || typeof longitude !== "number") {
      return null;
    }
    return {
      kind: "location",
      waMediaId: null,
      mimeType: null,
      fileName: null,
      caption: null,
      payload: msg.location,
      fetchStatus: "available",
    };
  }
  if (msg.type === "contacts" && Array.isArray(msg.contacts) && msg.contacts.length) {
    return {
      kind: "contacts",
      waMediaId: null,
      mimeType: null,
      fileName: null,
      caption: null,
      payload: msg.contacts,
      fetchStatus: "available",
    };
  }
  if ((BINARY_MEDIA_TYPES as Set<string>).has(msg.type)) {
    const media = msg[msg.type as "image" | "video" | "audio" | "document" | "sticker"] as
      | WebhookMediaPayload
      | undefined;
    if (!media?.id) return null;
    return {
      kind: msg.type as MediaInput["kind"],
      waMediaId: media.id,
      mimeType: media.mime_type ?? null,
      fileName: media.filename ?? null,
      caption: media.caption ?? null,
      payload: null,
      fetchStatus: "pending",
    };
  }
  return null;
}

/**
 * Crea el media_asset de un mensaje recién insertado y dispara la descarga en
 * segundo plano si hay binario. Jamás lanza hacia el webhook (FR-013).
 */
async function attachMediaAsset(
  organizationId: string,
  messageId: string,
  media: MediaInput
): Promise<typeof schema.mediaAsset.$inferSelect | null> {
  try {
    const db = getDb();
    const inserted = await db
      .insert(schema.mediaAsset)
      .values({
        id: newId("mediaAsset"),
        organizationId,
        kind: media.kind,
        waMediaId: media.waMediaId,
        mimeType: media.mimeType,
        fileName: media.fileName,
        caption: media.caption,
        payload: media.payload ?? null,
        fetchStatus: media.fetchStatus,
      })
      .returning();
    const asset = inserted[0];
    if (!asset) return null;
    await db
      .update(schema.message)
      .set({ mediaAssetId: asset.id })
      .where(eq(schema.message.id, messageId));
    if (asset.fetchStatus === "pending") {
      // Descarga in-process, sin bloquear la ingesta; on-demand reintenta.
      void ensureAssetAvailable(organizationId, asset.id).catch(() => {});
    }
    return asset;
  } catch (err) {
    console.warn(`[media] no se pudo registrar el adjunto de ${messageId}:`, err);
    return null;
  }
}

/**
 * Alta/resolución de contacto por teléfono (alta manual / seeds). La ingesta
 * del webhook usa `getOrCreateContactByIdentity` (003) — este helper deriva la
 * identidad del teléfono normalizado y delega ahí.
 */
export async function getOrCreateContact(
  organizationId: string,
  phone: string,
  name?: string | null
) {
  const normalized = normalizeMx(phone);
  return getOrCreateContactByIdentity(organizationId, {
    identity: normalized,
    phone: normalized,
    waUserId: null,
    profileName: name ?? null,
  });
}

export async function getOrCreateConversation(
  organizationId: string,
  contactId: string,
  opts?: {
    channel?: Channel;
    threadRef?: string | null;
    /** Forzar el agente al crear (una automatización que abre el chat lo crea APAGADO). Sin él, hereda la pausa del contacto. */
    aiEnabled?: boolean;
  }
) {
  const db = getDb();
  const inserted = await db
    .insert(schema.conversation)
    .values({
      id: newId("conversation"),
      organizationId,
      contactId,
      channel: opts?.channel ?? "whatsapp",
      channelThreadRef: opts?.threadRef ?? null,
      // 027: hereda la pausa del contacto en el mismo INSERT. Si se leyera
      // antes, cada mensaje entrante pagaría una consulta más, y entre la
      // lectura y la inserción cabría el primer turno del agente.
      aiEnabled:
        opts?.aiEnabled !== undefined
          ? opts.aiEnabled
          : sql<boolean>`coalesce((select not c.ai_paused from contact c where c.id = ${contactId}), true)`,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return inserted[0];

  const rows = await db
    .select()
    .from(schema.conversation)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.contactId, contactId),
        eq(schema.conversation.isTest, false)
      )
    )
    .limit(1);
  const existing = rows[0];
  if (!existing) throw new Error("conversación no encontrada tras upsert");
  // 014: el hilo de la plataforma puede aparecer despues (o cambiar); se
  // guarda en cuanto se conoce para poder responder.
  if (opts?.threadRef && existing.channelThreadRef !== opts.threadRef) {
    await db
      .update(schema.conversation)
      .set({ channelThreadRef: opts.threadRef, updatedAt: new Date() })
      .where(eq(schema.conversation.id, existing.id));
    existing.channelThreadRef = opts.threadRef;
  }
  return existing;
}

/**
 * Procesa el `value` de un cambio `messages` del webhook: mensajes entrantes
 * (idempotentes por wa_message_id) y actualizaciones de estado.
 */
export async function processMessagesValue(
  value: WebhookValue,
  opts: OpcionesIngesta = {}
): Promise<void> {
  const phoneNumberId = value.metadata?.phone_number_id;
  if (!phoneNumberId) return;

  const credentials = await getCredentialsByPhoneNumberId(phoneNumberId);
  if (!credentials) {
    // Caso típico: webhook/override configurado ANTES de guardar la conexión
    // en el wizard — el evento llega pero no hay a qué organización enrutarlo.
    console.warn(
      `[webhook] evento para phone_number_id desconocido (${phoneNumberId}): ` +
        "guarda la conexión en Configuración → WhatsApp para recibir mensajes"
    );
    return;
  }

  const organizationId = credentials.organizationId;

  // Un fallo en un estado o en un mensaje NO corta a los demás del mismo aviso: se sigue y, al final, se relanza el
  // primero. El webhook responde entonces un error y Meta reintenta; lo ya guardado se descarta por duplicado.
  let primerError: unknown = null;
  const fallo = (err: unknown, que: string) => {
    console.error(`[webhook] error en ${que}:`, err instanceof Error ? err.message : err);
    primerError ??= err;
  };

  for (const status of value.statuses ?? []) {
    try {
      await applyStatusUpdate(organizationId, status);
    } catch (err) {
      fallo(err, `el estado de ${status.id}`);
    }
  }

  for (const msg of value.messages ?? []) {
    if (!SUPPORTED_TYPES.has(msg.type) && !BUTTON_REPLY_TYPES.has(msg.type)) {
      continue; // reacciones, etc.: ignorar
    }
    const contenido = contenidoEntrante(msg);
    if (!contenido) {
      console.warn(
        `[webhook] respuesta de botón ${msg.id} (${msg.type}) sin rótulo ni identificador: descartada`
      );
      continue;
    }
    const resolved = resolveIdentity(msg, value.contacts);
    if (!resolved) {
      // Mensaje sin NINGUNA identidad utilizable (ni teléfono ni BSUID):
      // registrar y descartar — jamás reventar el webhook (003).
      console.warn(
        `[webhook] mensaje ${msg.id} sin identidad utilizable (sin from ni from_user_id): descartado`
      );
      continue;
    }
    try {
      await ingestInboundMessage(
        {
          organizationId,
          identity: resolved,
          waMessageId: msg.id,
          type: contenido.type,
          text: contenido.text,
          buttonId: botonIdEntrante(msg),
          timestamp: msg.timestamp,
          media: mediaInputFrom(msg),
          // 018: normalizado aquí, en el adaptador del canal; la ingesta no sabe
          // de qué forma lo mandó Meta.
          anuncio: anuncioDeWhatsapp(msg.referral),
        },
        opts
      );
    } catch (err) {
      fallo(err, `el mensaje ${msg.id}`);
    }
  }
  if (primerError) throw primerError;
}

/**
 * Metadatos SEGUROS de un eco que se descarta, para el registro: solo la FORMA del evento, nunca su contenido.
 * Sin texto, sin teléfonos ni BSUID, sin valores: únicamente el id del mensaje, el tipo (acotado), los NOMBRES de los
 * campos del evento y de `contacts[]`, y los ids de la cuenta. Sirve para ver, en el próximo eco real, qué campos trae
 * cuando falta el destinatario (`to`) sin exponer a nadie.
 */
export function resumenEcoDescartado(
  echo: WebhookMessage,
  value: WebhookValue,
  organizationId: string | null
): {
  id: string | null;
  type: string | null;
  campos: string[];
  camposContactos: string[];
  contactos: number;
  phoneNumberId: string | null;
  organizationId: string | null;
} {
  const nombres = (o: unknown) => (o && typeof o === "object" ? Object.keys(o as object) : []);
  // Un tipo inesperado se acota y se limpia: nunca se vuelca tal cual un texto arbitrario al registro.
  const acotado = (v: unknown, max: number) =>
    typeof v === "string" ? v.replace(/[^\w.:-]/g, "_").slice(0, max) : null;
  const contactos = Array.isArray(value.contacts) ? value.contacts : [];
  return {
    id: acotado(echo?.id, 128),
    type: acotado(echo?.type, 40),
    campos: nombres(echo).sort(),
    camposContactos: [...new Set(contactos.flatMap(nombres))].sort(),
    contactos: contactos.length,
    phoneNumberId: acotado(value.metadata?.phone_number_id, 64),
    organizationId: acotado(organizationId, 64),
  };
}

/**
 * 008 — Echoes de coexistence (`smb_message_echoes`): mensajes que el dueño
 * envió A MANO desde la app de WhatsApp Business del teléfono. Se registran
 * como salientes `origin='manual'` y pausan la IA (decisión del dueño
 * 2026-08-04). JAMÁS tocan la ventana de 24 h ni disparan al agente.
 */
export async function processEchoesValue(value: WebhookValue): Promise<void> {
  const phoneNumberId = value.metadata?.phone_number_id;
  if (!phoneNumberId) return;

  const credentials = await getCredentialsByPhoneNumberId(phoneNumberId);
  if (!credentials) {
    console.warn(
      `[webhook] echo para phone_number_id desconocido (${phoneNumberId}): descartado`
    );
    return;
  }

  // Meta documenta `message_echoes`; parser tolerante a `messages` (R1).
  const echoes = value.message_echoes ?? value.messages ?? [];
  for (const echo of echoes) {
    if (!SUPPORTED_TYPES.has(echo.type)) {
      console.warn("[webhook] echo descartado (tipo no soportado)", resumenEcoDescartado(echo, value, credentials.organizationId));
      continue;
    }
    if (!echo.to) {
      console.warn("[webhook] echo descartado (sin destinatario)", resumenEcoDescartado(echo, value, credentials.organizationId));
      continue;
    }
    try {
      await ingestManualEcho(credentials.organizationId, echo);
    } catch (err) {
      // Un echo malformado jamás tumba el webhook (edge case del spec).
      console.error(`[webhook] error procesando echo ${echo.id}:`, err);
    }
  }
}

async function ingestManualEcho(
  organizationId: string,
  echo: WebhookMessage
): Promise<void> {
  const db = getDb();
  const identity = normalizeMx(echo.to!);

  const { contact } = await getOrCreateContactByIdentity(organizationId, {
    identity,
    phone: identity,
    waUserId: null,
    profileName: null,
  });
  const conversation = await getOrCreateConversation(organizationId, contact.id);

  const waTimestamp = toDate(echo.timestamp);

  // Idempotencia dura: los mensajes ya registrados (o echoes repetidos) no
  // duplican efectos — mismo wa_message_id → sin inserción ni handoff extra.
  // Mensaje y marca de la conversación en UNA transacción (ver `persistInboundMessage`); solo lastMessageAt, y
  // monótona: un mensaje del negocio NUNCA abre la ventana de 24 h ni retrocede la lista.
  const message = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(schema.message)
      .values({
        id: newId("message"),
        organizationId,
        conversationId: conversation.id,
        waMessageId: echo.id,
        direction: "out",
        type: echo.type,
        text: echo.text?.body ?? null,
        status: "sent",
        origin: "manual",
        waTimestamp,
      })
      .onConflictDoNothing({ target: [schema.message.waMessageId] })
      .returning();
    const nuevo = inserted[0];
    if (!nuevo) return null; // duplicado
    await tx
      .update(schema.conversation)
      .set({
        lastMessageAt: marcaMonotona(schema.conversation.lastMessageAt, waTimestamp),
        updatedAt: new Date(),
      })
      .where(eq(schema.conversation.id, conversation.id));
    return nuevo;
  });
  if (!message) return; // duplicado

  const mediaInput = mediaInputFrom(echo);
  const asset = mediaInput
    ? await attachMediaAsset(organizationId, message.id, mediaInput)
    : null;

  // 041: el acuse de un mensaje escrito desde el teléfono puede llegar antes que su eco.
  await reclaimOrphanStatus(organizationId, echo.id).catch((err) =>
    console.warn(`[webhook] no se pudo reclamar el estado de ${echo.id}:`, err)
  );

  // 044: un operador que responde desde la app del teléfono también es «primera respuesta».
  await avanzarPorRespuesta(organizationId, conversation.id);

  // Pausa automática de la IA, idempotente y atómica (solo si no hay handoff).
  const paused = await db
    .update(schema.conversation)
    .set({
      aiEnabled: false,
      handoffAt: new Date(),
      handoffReason: "manual_reply",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(schema.conversation.id, conversation.id),
        sql`${schema.conversation.handoffAt} is null`
      )
    )
    .returning();
  if (paused[0]) {
    console.log(
      `[webhook] respuesta manual del dueño en ${conversation.id} — IA pausada (manual_reply)`
    );
  }

  publish(organizationId, {
    type: "message.new",
    data: {
      conversationId: conversation.id,
      message: serializeMessage(message, asset),
    },
  });
  publish(organizationId, {
    type: "conversation.updated",
    data: { conversation: { id: conversation.id } },
  });
}

type EntranteInput = {
  organizationId: string;
  identity: ResolvedIdentity;
  waMessageId: string;
  type: string;
  text: string | null;
  /** Paso 4 botones: id del botón tocado; solo lo usa la espera de respuesta. */
  buttonId?: string | null;
  timestamp: string;
  media?: MediaInput | null;
  /** 014: hilo en la plataforma de origen (Zernio); null en WhatsApp. */
  threadRef?: string | null;
  /** 016/018: el anuncio que abrió la conversación, ya normalizado por el canal. */
  anuncio?: AnuncioDeOrigen | null;
};

export type OpcionesIngesta = {
  /**
   * Si se da, el mensaje se GUARDA y se avisa a la Bandeja dentro de la llamada, pero los seguimientos (lead, baja,
   * espera de respuesta, agente) se entregan a esta función en vez de correr aquí. El webhook los ejecuta en `after()`
   * tras responder 200. Sin ella corren en línea, en orden (los demás canales y las pruebas).
   */
  diferir?: (seguimiento: SeguimientoEntrante) => void;
};

export async function ingestInboundMessage(
  input: EntranteInput,
  opts: OpcionesIngesta = {}
): Promise<void> {
  const seguimientos = await persistInboundMessage(input);
  for (const s of seguimientos) {
    if (opts.diferir) opts.diferir(s);
    else await ejecutarSeguimiento(s);
  }
}

async function persistInboundMessage(input: EntranteInput): Promise<SeguimientoEntrante[]> {
  const db = getDb();
  const { organizationId } = input;

  const { contact } = await getOrCreateContactByIdentity(
    organizationId,
    input.identity
  );
  const conversation = await getOrCreateConversation(
    organizationId,
    contact.id,
    { channel: contact.channel, threadRef: input.threadRef ?? null }
  );

  // 016/018 — Si el mensaje viene de un anuncio, capturar su origen ANTES del
  // dedup de mensaje: es idempotente por sí mismo (el primer anuncio gana) y
  // así un reintento de Meta que llegue con el referral no lo pierde por
  // haberse cortado antes en el dedup. Siempre, desde 018: la bandeja dice de
  // qué anuncio llegó cada quien; sin la bandera ATRIBUCION se guarda sin el
  // identificador de clic (lo decide `registrarAnuncioDeOrigen`). Si falla,
  // el mensaje del cliente entra igual: el anuncio es contexto, el mensaje es
  // lo que importa.
  if (input.anuncio) {
    try {
      // El flujo `ad_referral` se dispara dentro del registro y su puerta de ventana de 24 h mira `lastInboundAt`:
      // sin esto, en un contacto NUEVO valdría `null` (el mensaje aún no se inserta) y todo flujo cuyo primer paso
      // es texto o medio se descartaría como `window_closed`, dejando hablar solo al agente. Solo avanza (monótono):
      // un reintento o un mensaje viejo no lo retrocede.
      const entranteEn = toDate(input.timestamp);
      await db
        .update(schema.conversation)
        .set({
          // `sql.param` con la columna: el `Date` crudo dentro de `sql` no lleva el codificador de timestamp y el
          // driver lo rechazaba, con lo que la marca no se escribía (y el `catch` de abajo lo callaba).
          lastInboundAt: sql`greatest(coalesce(${schema.conversation.lastInboundAt}, ${sql.param(entranteEn, schema.conversation.lastInboundAt)}), ${sql.param(entranteEn, schema.conversation.lastInboundAt)})`,
        })
        .where(eq(schema.conversation.id, conversation.id))
        .catch((err) => {
          // No se corta el mensaje del cliente, pero tampoco se calla: sin la marca el flujo por anuncio puede caer en
          // `window_closed`.
          console.warn(
            `[ingesta] no se pudo marcar lastInboundAt (org ${organizationId}, conversación ${conversation.id}, mensaje ${input.waMessageId}):`,
            err instanceof Error ? err.message : err
          );
        });
      await registrarAnuncioDeOrigen({
        organizationId,
        contactId: contact.id,
        conversationId: conversation.id,
        anuncio: input.anuncio,
        isTest: conversation.isTest,
      });
    } catch (err) {
      console.warn(
        `[atribucion] no se registró el anuncio de ${conversation.id}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  const waTimestamp = toDate(input.timestamp);

  // 1) LO IMPRESCINDIBLE, en UNA transacción: el mensaje y la marca de la conversación (última actividad y no leídos).
  // Antes eran dos escrituras sueltas: si la segunda fallaba, el mensaje quedaba guardado sin avisar a la Bandeja y el
  // reintento de Meta se descartaba como duplicado. Ahora o entra todo o no entra nada, y el reintento sí lo completa.
  // Idempotencia dura: mismo wa_message_id → sin efectos adicionales.
  const message = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(schema.message)
      .values({
        id: newId("message"),
        organizationId,
        conversationId: conversation.id,
        waMessageId: input.waMessageId,
        direction: "in",
        type: input.type,
        text: input.text,
        status: "delivered",
        waTimestamp,
      })
      .onConflictDoNothing({ target: [schema.message.waMessageId] })
      .returning();
    const nuevo = inserted[0];
    if (!nuevo) return null; // duplicado
    await tx
      .update(schema.conversation)
      .set({
        // Monótonas: un entrante tardío no retrocede la lista ni acorta la ventana de 24 h.
        lastInboundAt: marcaMonotona(schema.conversation.lastInboundAt, waTimestamp),
        lastMessageAt: marcaMonotona(schema.conversation.lastMessageAt, waTimestamp),
        unreadCount: sql`${schema.conversation.unreadCount} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(schema.conversation.id, conversation.id));
    return nuevo;
  });
  if (!message) return []; // duplicado

  const asset = input.media
    ? await attachMediaAsset(organizationId, message.id, input.media)
    : null;

  // Lo que ve la Bandeja va ANTES que cualquier trabajo secundario.
  publish(organizationId, {
    type: "message.new",
    data: {
      conversationId: conversation.id,
      message: serializeMessage(message, asset),
    },
  });
  publish(organizationId, {
    type: "conversation.updated",
    data: { conversation: { id: conversation.id } },
  });

  // 2) LO SECUNDARIO: se devuelve como tareas para que el webhook responda cuando el mensaje ya está guardado y las
  // ejecute después (`after()`), cada una con su error a la vista.
  const contactId = contact.id;
  const conversationId = conversation.id;
  return [
    {
      etiqueta: "actividad del lead",
      mensajeId: message.id,
      ejecutar: () => onLeadActivity(organizationId, contactId, waTimestamp),
    },
    {
      // Automatizaciones (037): «STOP», «baja»… da de baja de los mensajes automáticos y cancela sus ejecuciones. Va
      // ANTES de la respuesta a un `wait_reply`: una baja no cuenta como «otra cosa».
      etiqueta: "baja por palabra clave",
      mensajeId: message.id,
      ejecutar: () => onInboundOptOut({ organizationId, contactId, text: input.text }),
    },
    {
      // Si un flujo esperaba la respuesta de este contacto (`wait_reply`), la reanuda.
      etiqueta: "respuesta a una espera",
      mensajeId: message.id,
      ejecutar: () =>
        onInboundReply({
          organizationId,
          contactId,
          text: input.text,
          messageId: message.id,
          buttonId: input.buttonId ?? null,
        }),
    },
    {
      // Segmentos: el botón «Sí, agendar» / «No por ahora» de una plantilla de seguimiento se anota en la campaña.
      etiqueta: "respuesta a una campaña de segmento",
      mensajeId: message.id,
      ejecutar: () =>
        onInboundCampaignReply({ organizationId, contactId, text: input.text, buttonId: input.buttonId ?? null }),
    },
    {
      etiqueta: "turno del agente",
      mensajeId: message.id,
      ejecutar: () => maybeRunAgentTurn(conversationId, organizationId, message.id),
    },
  ];
}

/** Un trabajo secundario de un entrante ya guardado (lead, baja, espera de respuesta, agente). */
export type SeguimientoEntrante = {
  etiqueta: string;
  mensajeId: string;
  ejecutar: () => Promise<unknown>;
};

/** Ejecuta un seguimiento sin tumbar a los demás: el error queda en el registro, con qué falló y de qué mensaje. */
export async function ejecutarSeguimiento(s: SeguimientoEntrante): Promise<void> {
  try {
    await s.ejecutar();
  } catch (err) {
    console.error(
      `[ingesta] seguimiento «${s.etiqueta}» falló (mensaje ${s.mensajeId}):`,
      err instanceof Error ? err.message : err
    );
  }
}

function toDate(timestamp: string): Date {
  const n = Number(timestamp);
  if (Number.isFinite(n) && n > 0) return new Date(n * 1000);
  return new Date();
}

export function serializeMessage(
  m: typeof schema.message.$inferSelect,
  media: typeof schema.mediaAsset.$inferSelect | null = null
) {
  return {
    id: m.id,
    conversationId: m.conversationId,
    direction: m.direction,
    type: m.type,
    text: m.text,
    status: m.status,
    /** Motivo del fallo, ya traducido a algo accionable (`describeSendError`). */
    error: m.error,
    aiGenerated: m.aiGenerated,
    origin: m.origin,
    media: media
      ? {
          assetId: media.id,
          kind: media.kind,
          mimeType: media.mimeType,
          fileName: media.fileName,
          fileSize: media.fileSize,
          caption: media.caption,
          fetchStatus: media.fetchStatus,
          payload: media.payload,
        }
      : null,
    createdAt: (m.waTimestamp ?? m.createdAt).toISOString(),
  };
}
