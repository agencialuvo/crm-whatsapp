import { asc, eq } from "drizzle-orm";
import { shouldReplaceAttribution } from "@/lib/ad-flow";
import { hasActiveAdFlow } from "@/server/attribution/ad-flow";
import { emitAdReferral } from "@/server/automation/ad-referral";
import { registrarInteresDeAnuncio } from "@/server/segments/contact-interest";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import type { AnuncioDto } from "@/lib/types";
import { adCreativeLocalCopy, descargaEnCurso, guardarCreativo } from "@/server/attribution/creativo";
import { atribucionEnabled } from "@/server/attribution/flag";
import { enqueueAdLookup } from "@/server/attribution/meta-ads/catalog";
import {
  anuncioDeWhatsapp,
  sinIdentificadorDeClic,
  type AnuncioDeOrigen,
} from "@/server/attribution/referral";

/**
 * 016 + 018 — De qué anuncio vino una conversación.
 *
 * El `referral` solo llega cuando el mensaje viene de un anuncio
 * Click-to-WhatsApp, y normalmente solo en el PRIMER mensaje de la
 * conversación. Desde 018 se guarda siempre, para que la bandeja diga de qué
 * anuncio llegó cada persona; su `ctwa_clid` —la llave para reportarle a Meta
 * (016)— solo con la bandera `ATRIBUCION` encendida.
 */

/**
 * Lo que de verdad se guarda de un anuncio. Sin la bandera, sin identificador
 * de clic (018, D2). Aparte y puro para poder probar las dos posiciones.
 */
export function anuncioParaGuardar(
  anuncio: AnuncioDeOrigen,
  atribuye: boolean = atribucionEnabled()
): AnuncioDeOrigen {
  return atribuye ? anuncio : sinIdentificadorDeClic(anuncio);
}

/**
 * El primer anuncio gana. `ON CONFLICT DO NOTHING` sobre el UNIQUE de
 * (organización, conversación) —y no un "consulta y luego inserta"— porque Meta
 * reintenta el webhook y dos entregas simultáneas ganarían la carrera las dos
 * (Constitución IV).
 */
export async function registrarAnuncioDeOrigen(input: {
  organizationId: string;
  contactId: string;
  conversationId: string;
  anuncio: AnuncioDeOrigen;
  /**
   * Bloque 3 — Conversación del Laboratorio: no se registra NADA (ni la fila, ni la cola de la Marketing API, ni
   * los flujos `ad_referral`). Hoy la ingesta solo usa conversaciones reales; esto lo garantiza aunque cambie.
   */
  isTest?: boolean;
}): Promise<void> {
  if (input.isTest) return;
  const db = getDb();
  const a = anuncioParaGuardar(input.anuncio);
  const creadas = await db
    .insert(schema.adAttribution)
    .values({
      id: newId("adAttribution"),
      organizationId: input.organizationId,
      contactId: input.contactId,
      conversationId: input.conversationId,
      ctwaClid: a.ctwaClid,
      sourceId: a.sourceId,
      sourceType: a.sourceType,
      sourceUrl: a.sourceUrl,
      headline: a.headline,
      body: a.body,
      mediaType: a.mediaType,
      raw: a.raw,
    })
    .onConflictDoNothing({
      target: [
        schema.adAttribution.organizationId,
        schema.adAttribution.conversationId,
      ],
    })
    .returning({ id: schema.adAttribution.id });

  // 038 — Deja el anuncio en la cola de la Marketing API (jerarquía y gasto). Solo con la bandera y con
  // credenciales; una consulta local, jamás una llamada a Meta; nunca lanza. También en la reentrega: es idempotente.
  if (a.sourceId && atribucionEnabled()) {
    await enqueueAdLookup({
      organizationId: input.organizationId,
      sourceId: a.sourceId,
      sourceType: a.sourceType,
    });
  }

  // Ya había un anuncio en esta conversación: el primero gana, SALVO que no tuviera flujo de enrutamiento y
  // este sí. Así el agente no pierde el flujo por haber entrado antes por un anuncio sin configurar.
  let reemplazada = false;
  if (!creadas[0] && a.sourceId && atribucionEnabled()) {
    reemplazada = await reemplazarSiGanaElFlujo(input.organizationId, input.conversationId, a);
  }

  // Automatizaciones: una atribución NUEVA (o reemplazada) arranca los flujos `ad_referral`. Una reentrega del
  // webhook, o un anuncio que no gana, no. Nunca lanza.
  if ((creadas[0] || reemplazada) && a.sourceId) {
    await emitAdReferral({
      organizationId: input.organizationId,
      contactId: input.contactId,
      sourceId: a.sourceId,
      headline: a.headline,
    });
  }

  // Segmentos (Paso 2): si el anuncio tiene flujo con servicio u oferta, ese es el interés del contacto. Es contexto:
  // nunca lanza ni retrasa el mensaje. Sin la bandera `ATRIBUCION` el enrutamiento no aplica, así que tampoco se anota.
  if ((creadas[0] || reemplazada) && a.sourceId && atribucionEnabled()) {
    await registrarInteresDeAnuncio({
      organizationId: input.organizationId,
      contactId: input.contactId,
      sourceId: a.sourceId,
    });
  }

  // Solo la fila nueva (o reemplazada) baja imagen: una reentrega no dispara otra descarga.
  if ((creadas[0] || reemplazada) && a.sourceId && a.imageUrl) {
    const { organizationId, conversationId } = input;
    const sourceId = a.sourceId;
    const imageUrl = a.imageUrl;
    void guardarCreativo({ organizationId, conversationId, sourceId, imageUrl }).catch(
      (err) =>
        console.warn(
          `[atribucion] imagen del anuncio ${sourceId} no guardada:`,
          err instanceof Error ? err.message : err
        )
    );
  }
}

/**
 * Sustituye el anuncio de la conversación por el nuevo SOLO si el actual no tiene flujo activo y el nuevo sí
 * (`shouldReplaceAttribution`). Nunca lanza hacia arriba: es contexto, el mensaje del cliente ya entró.
 * Devuelve si reemplazó.
 */
async function reemplazarSiGanaElFlujo(
  organizationId: string,
  conversationId: string,
  a: AnuncioDeOrigen
): Promise<boolean> {
  try {
    const actual = await getAttributionForConversation(organizationId, conversationId);
    if (!actual || actual.sourceId === a.sourceId) return false;
    const [existingHasFlow, incomingHasFlow] = await Promise.all([
      hasActiveAdFlow(organizationId, actual.sourceId),
      hasActiveAdFlow(organizationId, a.sourceId),
    ]);
    if (
      !shouldReplaceAttribution({
        existingSourceId: actual.sourceId,
        incomingSourceId: a.sourceId,
        existingHasFlow,
        incomingHasFlow,
      })
    ) {
      return false;
    }
    await getDb()
      .update(schema.adAttribution)
      .set({
        ctwaClid: a.ctwaClid,
        sourceId: a.sourceId,
        sourceType: a.sourceType,
        sourceUrl: a.sourceUrl,
        headline: a.headline,
        body: a.body,
        mediaType: a.mediaType,
        // La imagen era del anuncio anterior: se vuelve a copiar la del nuevo.
        imageAssetId: null,
        raw: a.raw,
      })
      .where(
        scoped(
          schema.adAttribution.organizationId,
          organizationId,
          eq(schema.adAttribution.id, actual.id)
        )
      );
    return true;
  } catch (err) {
    console.warn(
      `[atribucion] no se pudo evaluar el cambio de anuncio de ${conversationId}:`,
      err instanceof Error ? err.message : err
    );
    return false;
  }
}

/** Usada por la Conversions API (016): el anuncio de UNA conversación. */
export async function getAttributionForConversation(
  organizationId: string,
  conversationId: string
) {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.adAttribution)
    .where(
      scoped(
        schema.adAttribution.organizationId,
        organizationId,
        eq(schema.adAttribution.conversationId, conversationId)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

/** La fila del anuncio de origen de un contacto: el primero que lo trajo. */
async function primeraFilaDelContacto(organizationId: string, contactId: string) {
  const db = getDb();
  const filas = await db
    .select()
    .from(schema.adAttribution)
    .where(
      scoped(
        schema.adAttribution.organizationId,
        organizationId,
        eq(schema.adAttribution.contactId, contactId)
      )
    )
    .orderBy(asc(schema.adAttribution.createdAt), asc(schema.adAttribution.id))
    .limit(1);
  return filas[0] ?? null;
}

export async function anuncioDelContacto(
  organizationId: string,
  contactId: string
): Promise<AnuncioDto | null> {
  const fila = await primeraFilaDelContacto(organizationId, contactId);
  if (!fila) return null;
  return serializarAnuncio(fila, undefined, await jerarquiaDelAnuncio(organizationId, fila.sourceId));
}

export type JerarquiaDeAnuncio = {
  adName: string | null;
  adsetName: string | null;
  campaignName: string | null;
};

/**
 * 038 — Campaña › conjunto › anuncio del catálogo de la Marketing API. Solo con la bandera, y `null` si el
 * anuncio no está sincronizado: la tarjeta sigue diciendo lo que Meta mandó en el `referral`.
 */
export async function jerarquiaDelAnuncio(
  organizationId: string,
  sourceId: string | null
): Promise<JerarquiaDeAnuncio | null> {
  if (!sourceId || !atribucionEnabled()) return null;
  const filas = await getDb()
    .select({
      adName: schema.metaAd.adName,
      adsetName: schema.metaAd.adsetName,
      campaignName: schema.metaAd.campaignName,
    })
    .from(schema.metaAd)
    .where(
      scoped(
        schema.metaAd.organizationId,
        organizationId,
        eq(schema.metaAd.adId, sourceId),
        eq(schema.metaAd.status, "synced")
      )
    )
    .limit(1);
  return filas[0] ?? null;
}

/** Como mucho un intento de reparación por anuncio en esta ventana. */
export const REPARAR_CADA_MS = 10 * 60_000;

/**
 * El freno de la reparación, aparte para poder probarlo sin base: ¿toca
 * intentar esta clave ahora? Si sí, deja anotado el intento. Las claves viejas
 * se purgan para que el mapa no crezca sin fin.
 */
export function crearFreno(ventanaMs = REPARAR_CADA_MS, maxClaves = 5_000) {
  const ultimos = new Map<string, number>();
  return {
    intentar(clave: string, ahora = Date.now()): boolean {
      const anterior = ultimos.get(clave);
      if (anterior !== undefined && ahora - anterior < ventanaMs) return false;
      ultimos.set(clave, ahora);
      if (ultimos.size > maxClaves) {
        for (const [k, t] of ultimos) {
          if (ahora - t >= ventanaMs) ultimos.delete(k);
        }
      }
      return true;
    },
    get claves() {
      return ultimos.size;
    },
  };
}

const frenoDeReparacion = crearFreno();

/**
 * Si la imagen no se pudo copiar al llegar (la red tropezó más de una vez, o
 * la fila es de antes de 018), se vuelve a intentar cuando alguien abre el
 * contacto: la URL de Meta suele seguir viva unos días, y es justo cuando la
 * tarjeta se va a ver.
 *
 * No bloquea la lectura, y va con freno: el panel pide el detalle en cada
 * evento de la bandeja, y sin él una URL que ya no sirve se pediría a Meta una
 * y otra vez.
 */
export function repararImagenSiFalta(organizationId: string, contactId: string): void {
  void (async () => {
    const fila = await primeraFilaDelContacto(organizationId, contactId);
    if (!fila || fila.imageAssetId || !fila.sourceId) return;
    // La copia de la llegada sigue en marcha: no es un fallo, y gastar aquí el
    // intento de la ventana dejaría sin reparar lo que de verdad falle.
    // Sin copia local de creativos no hay nada que reparar (y no se gasta el intento de la ventana).
    if (!adCreativeLocalCopy()) return;
    if (descargaEnCurso(organizationId, fila.sourceId)) return;
    if (!frenoDeReparacion.intentar(`${organizationId}:${fila.sourceId}`)) return;

    // El `raw` conserva las claves de imagen (también el de las filas de 016).
    const anuncio = anuncioDeWhatsapp(fila.raw);
    if (!anuncio?.imageUrl) return;
    await guardarCreativo({
      organizationId,
      conversationId: fila.conversationId,
      sourceId: fila.sourceId,
      imageUrl: anuncio.imageUrl,
    });
  })().catch((err) =>
    console.warn(
      `[atribucion] reparación de imagen del contacto ${contactId} falló:`,
      err instanceof Error ? err.message : err
    )
  );
}

/**
 * Lo que ve la bandeja. El `ctwa_clid` NO viaja: es el identificador del clic
 * para la Conversions API, y a quien atiende solo le sirve saber si existe. Y
 * ni eso sin la bandera: «Meta identificó el clic» solo tiene sentido en una
 * instancia que atribuye (018, D2), aunque la fila sea de cuando lo hacía.
 */
export function serializarAnuncio(
  fila: typeof schema.adAttribution.$inferSelect,
  atribuye: boolean = atribucionEnabled(),
  jerarquia: JerarquiaDeAnuncio | null = null
): AnuncioDto {
  return {
    ...(jerarquia && atribuye ? jerarquia : {}),
    sourceId: fila.sourceId,
    sourceType: fila.sourceType,
    // El enlace va a un `href`: solo https, aunque la ingesta ya filtró.
    sourceUrl: fila.sourceUrl?.startsWith("https://") ? fila.sourceUrl : null,
    headline: fila.headline,
    body: fila.body,
    mediaType: fila.mediaType,
    imageAssetId: fila.imageAssetId,
    hasCtwaClid: atribuye && fila.ctwaClid !== null,
    capturedAt: fila.createdAt.toISOString(),
  };
}
