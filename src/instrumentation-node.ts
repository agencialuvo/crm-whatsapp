import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { mediaDirStatus } from "@/server/media-dir";
import { diagnosticarR2 } from "@/server/storage/config";
import { leerConfigDespacho } from "@/server/brains/config";
import { iniciarWorker, tanda } from "@/server/dispatch/worker";
import { cifrarSecretosEnClaro } from "@/server/zernio/secreto-guardado";
import { backfillBusinessProfiles, seedPlatformCatalog } from "@/server/seed/platform-catalog";

/**
 * 008 — Aviso al arranque si MEDIA_DIR no es escribible. Sin esto, el primer
 * síntoma era un 500 al subir el logo o el icono, o adjuntos entrantes "no
 * disponibles" (se reintentan al abrirlos, pero solo mientras Meta los
 * conserve), con el EACCES enterrado en el log de un request. Se prueba
 * escribiendo de verdad (lo mismo que hará saveMediaFile) y nunca tumba el
 * arranque: el resto del CRM funciona sin adjuntos.
 *
 * El sondeo vive en `server/media-dir.ts` y es el mismo que `/api/health`
 * expone como `mediaWritable` (#82): este resultado queda cacheado y el
 * healthcheck lo reutiliza en vez de volver a escribir.
 */
export async function checkMediaDir(): Promise<void> {
  const media = await mediaDirStatus();
  // Sin entorno válido no hay nada que sondear: lo reporta, con detalle, el
  // primer getEnv() de la app.
  if (!media || media.writable) return;
  console.error(
    `[boot] MEDIA_DIR=${media.dir} no es escribible (${media.code}): los adjuntos entrantes, el logo y el icono NO se van a poder guardar. ` +
      "En Docker: monta un volumen persistente en /data (la imagen ya usa /data/media) y arranca el contenedor como root —el default—, " +
      "que el entrypoint le da el volumen al usuario de la app. Fuera de Docker: apunta MEDIA_DIR a un directorio escribible."
  );
}

/**
 * Hallazgo D — Aviso al arranque si `R2_STORAGE=on` pero la configuración de R2 está incompleta o mal puesta. Sin esto
 * el sistema degradaba a `MEDIA_DIR` sin decir nada y el disco de Render volvía a llenarse. Solo nombra las variables
 * (nunca sus valores) y nunca tumba el arranque. Con R2 apagado o completo no escribe nada.
 */
export function checkR2Config(): void {
  const d = diagnosticarR2();
  if (d.estado !== "incompleto") return;
  console.error(`[boot] AVISO R2: ${d.mensaje}. Corrige las variables y reinicia; \`pnpm doctor\` y /api/health (r2) muestran el estado.`);
}

/**
 * Limpieza al arranque (FR-034): corridas del Laboratorio que quedaron
 * "running" tras un reinicio → fallidas. Solo corre en el runtime Node.
 */
export async function cleanupOrphanRuns(): Promise<void> {
  try {
    const db = getDb();
    const updated = await db
      .update(schema.agentTestRun)
      .set({
        status: "failed",
        error: "Interrumpida por un reinicio del servidor",
        finishedAt: new Date(),
      })
      .where(eq(schema.agentTestRun.status, "running"))
      .returning({ id: schema.agentTestRun.id });
    if (updated.length > 0) {
      console.log(
        `[boot] ${updated.length} corrida(s) del Laboratorio huérfana(s) marcada(s) como fallida(s)`
      );
    }
  } catch (err) {
    // La BD puede no estar lista aún (migraciones corren antes del server).
    console.error("[boot] limpieza de corridas huérfanas falló:", err);
  }
}

/**
 * 030 — Cifra los secretos de firma de Zernio que una versión anterior guardó
 * en claro. Va aquí y no en `migrate.mjs` porque cifrar necesita la
 * `ENCRYPTION_KEY` validada y el mismo `encryptSecret` que el token, y porque
 * así corre también con `next dev` (spec 030, D3). Nunca tumba el arranque:
 * mientras una fila no esté cifrada, su secreto se sigue leyendo (D5).
 */
export async function encryptLegacySecrets(): Promise<void> {
  try {
    const cifrados = await cifrarSecretosEnClaro();
    if (cifrados > 0) {
      console.log(`[boot] ${cifrados} secreto(s) de firma de Zernio cifrado(s) en reposo`);
    }
  } catch (err) {
    console.error(
      "[boot] no se pudieron cifrar los secretos de firma de Zernio guardados en claro; se reintenta en el próximo arranque:",
      err instanceof Error ? err.message : "error desconocido"
    );
  }
}

/**
 * 021 — Reanuda el despacho al arrancar. Sin esto, un turno que quedó
 * pendiente o a medio reintentar cuando el contenedor se reinició esperaría a
 * que llegara OTRO mensaje para que alguien encendiera el worker.
 *
 * Solo con el despacho activo: una instancia sin cerebro no barre nada. Y lo
 * mal configurado se dice aquí una vez, además de en la tarjeta «Quién
 * responde»: es el log que alguien mira cuando el agente no contesta.
 */
export function resumeDispatch(): void {
  const config = leerConfigDespacho();
  if (config.active) {
    iniciarWorker();
    void tanda();
    console.log(`[boot] despacho al cerebro activo → ${config.host}`);
    return;
  }
  if (config.problem === "url") {
    console.error(
      "[boot] BRAIN_DISPATCH_URL no es una URL http:// o https:// válida (sin usuario:clave): el despacho al cerebro queda INACTIVO."
    );
  } else if (config.problem === "sin_llave") {
    console.error(
      "[boot] BRAIN_DISPATCH_URL está definida pero falta BOT_API_KEY (mínimo 16 caracteres): el despacho al cerebro queda INACTIVO."
    );
  }
}

/**
 * Automatizaciones: arranca el worker de la cola solo si la instancia lo enciende (`AUTOMATIONS=on`).
 * Import dinámico: apagado, ni se cargan los módulos de envío. Un fallo aquí nunca tumba el arranque.
 */
export function resumeAutomations(): void {
  if (process.env.AUTOMATIONS === undefined) return;
  void import("@/server/automation/flag")
    .then(async ({ automationsEnabled }) => {
      if (!automationsEnabled()) return;
      const { startAutomationWorker, startTriggerScheduler, startCampaignScheduler, tickAutomations, tickTriggers } = await import(
        "@/server/automation/worker"
      );
      startAutomationWorker();
      startTriggerScheduler();
      startCampaignScheduler();
      void tickTriggers();
      void tickAutomations();
      console.log("[boot] automatizaciones activas");
    })
    .catch((err) => console.error("[boot] no se pudo iniciar el worker de automatizaciones:", err));
}

/**
 * 038 — Marketing API de Meta: arranca el temporizador de sincronización solo con la bandera `ATRIBUCION`.
 * Import dinámico: apagado, ni se cargan los módulos. Un fallo aquí nunca tumba el arranque.
 */
export function resumeMetaAds(): void {
  void import("@/server/attribution/flag")
    .then(async ({ atribucionEnabled }) => {
      if (!atribucionEnabled()) return;
      const { startMetaAdsWorker, tickMetaAds } = await import("@/server/attribution/meta-ads/worker");
      startMetaAdsWorker();
      void tickMetaAds();
      console.log("[boot] sincronización de campañas de Meta activa");
    })
    .catch((err) => console.error("[boot] no se pudo iniciar la sincronización de campañas:", err));
}

/**
 * Paso 3 — La sincronización de citas con Google Calendar: arranca su barrido solo con la agenda encendida
 * (`AGENDA`). Import dinámico: apagada, ni se cargan los módulos. Un fallo aquí nunca tumba el arranque.
 */
export function resumeCalendarSync(): void {
  void import("@/server/agenda/flag")
    .then(async ({ agendaEnabled }) => {
      if (!agendaEnabled()) return;
      const { startCalendarSyncSweeper, tickCalendarSync } = await import("@/server/agenda/calendar-sync/sweeper");
      startCalendarSyncSweeper();
      void tickCalendarSync();
    })
    .catch((err) => console.error("[boot] no se pudo iniciar la sincronización con Google Calendar:", err));
}

/**
 * Catálogo base de la plataforma (categorías de sector y plan por defecto).
 * Idempotente y nunca tumba el arranque: si la BD aún no está lista o la tabla
 * no existe, se reintenta en el próximo arranque.
 */
export async function seedPlatformData(): Promise<void> {
  try {
    const r = await seedPlatformCatalog();
    const perfiles = await backfillBusinessProfiles();
    if (perfiles > 0) console.log(`[boot] ${perfiles} negocio(s) anteriores recibieron su perfil de sector`);
    if (r.categories + r.plans > 0) {
      console.log(`[boot] catálogo de plataforma: ${r.categories} categoría(s) y ${r.plans} plan(es) nuevos`);
    }
  } catch (err) {
    console.error("[boot] no se pudo sembrar el catálogo de plataforma:", err instanceof Error ? err.message : err);
  }
}

/**
 * 041 — La barredera de envíos sin confirmar y de estados huérfanos. Del núcleo: corre siempre.
 * Import dinámico y a prueba de fallos: nunca tumba el arranque.
 */
export function resumeOutboxSweeper(): void {
  void import("@/server/inbox/outbox-sweeper")
    .then(({ startOutboxSweeper, tickOutbox }) => {
      startOutboxSweeper();
      void tickOutbox();
    })
    .catch((err) => console.error("[boot] no se pudo iniciar la barredera de envíos:", err));
}

/**
 * A5 — El barrido durable de turnos pendientes del agente: retoma a quien quedó sin contestar por un reinicio entre su
 * mensaje y el turno (que vive en memoria). Del núcleo: corre siempre (con un cerebro externo no hace nada). Import
 * dinámico y a prueba de fallos: nunca tumba el arranque. La primera pasada respeta el mismo máximo de 2 h y tope de 20.
 */
export function resumeAgentSweeper(): void {
  void import("@/server/ai/barrido")
    .then(({ startAgentSweeper, tickAgent }) => {
      startAgentSweeper();
      void tickAgent();
    })
    .catch((err) => console.error("[boot] no se pudo iniciar el barrido de turnos pendientes:", err));
}

/**
 * 045 — El vencimiento de pruebas (`trialing` de un plan de prueba → `past_due`). Del núcleo: corre siempre.
 * Import dinámico y a prueba de fallos: nunca tumba el arranque.
 */
export function resumeSubscriptionSweeper(): void {
  void import("@/server/saas/subscription-sweeper")
    .then(({ startSubscriptionSweeper, tickSubscriptions }) => {
      startSubscriptionSweeper();
      void tickSubscriptions();
    })
    .catch((err) => console.error("[boot] no se pudo iniciar el vencimiento de pruebas:", err));
}

/**
 * 048 — Mantenimiento de Medios: subidas directas sin confirmar y caché vencida del `media_id` de WhatsApp. Del núcleo:
 * corre siempre. Import dinámico y a prueba de fallos: nunca tumba el arranque.
 */
/**
 * Medios — con `MEDIA_VIDEO_OPTIMIZE` encendida, comprueba que `ffmpeg`/`ffprobe` sirven (ver `optimizar/binarios.ts`). Si no,
 * la bandera queda efectivamente apagada y se avisa a gritos: aceptar videos de 250 MB que luego fallarían todos sería peor.
 * Apagada, no ejecuta nada.
 */
export async function checkFfmpeg(): Promise<void> {
  try {
    const { parseVideoOptimizeFlag } = await import("@/server/medios/flag");
    if (!parseVideoOptimizeFlag(process.env.MEDIA_VIDEO_OPTIMIZE)) return;
    const { comprobarFfmpeg } = await import("@/server/medios/optimizar/binarios");
    const e = await comprobarFfmpeg();
    if (e.ok) console.log(`[boot] optimización de video activa (ffmpeg listo${e.zscale ? ", con tone-mapping HDR" : ", sin tone-mapping HDR"})`);
    else console.error(`[boot] MEDIA_VIDEO_OPTIMIZE=on pero ${e.motivo ?? "ffmpeg no está disponible"}: la optimización de video queda APAGADA (solo MP4 de hasta 16 MB)`);
  } catch (err) {
    console.error("[boot] no se pudo comprobar ffmpeg:", err instanceof Error ? err.message : err);
  }
}

/** Medios — arranca el trabajador que optimiza los videos en cola (solo con la bandera encendida y ffmpeg comprobado). */
export function resumeMediaOptimizer(): void {
  void import("@/server/medios/flag")
    .then(async ({ colaDeOptimizacionActiva }) => {
      if (!colaDeOptimizacionActiva()) return;
      const { startMediaOptimizer } = await import("@/server/medios/optimizar/trabajador");
      startMediaOptimizer();
      console.log("[boot] optimizador de video en marcha");
    })
    .catch((err) => console.error("[boot] no se pudo iniciar el optimizador de video:", err));
}

export function resumeMediaMaintenance(): void {
  void import("@/server/medios/mantenimiento")
    .then(({ startMediaMaintenance, tickMediaMaintenance }) => {
      startMediaMaintenance();
      void tickMediaMaintenance();
    })
    .catch((err) => console.error("[boot] no se pudo iniciar el mantenimiento de Medios:", err));
}
