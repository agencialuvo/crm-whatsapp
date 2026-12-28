import { sendInteractive, sendLibraryMedia, sendText } from "@/server/inbox/send";
import { sendTemplate } from "@/server/whatsapp/templates";
import { businessTimezone } from "@/server/analytics/period";
import { processRow, type Deps, type Row } from "@/server/automation/engine";
import * as queue from "@/server/automation/queue";
import { applyTag, contactFacts, moveContactToStage } from "@/server/automation/actions";
import { runFailureAlerts } from "@/server/automation/failure-alerts";
import { runBirthdayTrigger } from "@/server/automation/triggers";
import { runExpiryReminders } from "@/server/automation/expiry-reminders";
import { reconcileRedemptions } from "@/server/automation/loyalty-reconcile";
import { tickCampanas } from "@/server/segments/campanas";
import { runBirthdayMonitor } from "@/server/business/birthday-monitor";
import { runRepurchaseAuto } from "@/server/business/repurchase-reminders";
import { sweepExpenseRecurrences } from "@/server/business/expense-recurrence";
import { salonEnabled } from "@/server/business/flag";
import { loadMediaFile } from "@/server/automation/media";
import { handoffConversation } from "@/server/automation/handoff";
import { isOptedOut } from "@/server/automation/opt-out";
import { openConversationForAutomation } from "@/server/automation/open-chat";
import { codeJsEnabled } from "@/server/automation/flag";
import { runSandboxedCode } from "@/server/automation/sandbox";

/**
 * Automatizaciones — el worker: cada cierto tiempo toma las tareas vencidas de `automation_queue` y
 * las ejecuta con el motor.
 *
 * Dentro del proceso, como el resto del trabajo de fondo (sin colas externas: constitución II). Lo
 * que lo hace fiable no es el proceso sino la cola: si el contenedor se cae a mitad, la toma
 * (`locked_at`) vence y la tarea se reclama; si hay varias instancias, `claimDue` reparte las filas
 * sin repetirlas. Apagado por la bandera `AUTOMATIONS` (ver `flag.ts`): no arranca.
 */

const INTERVAL_MS = 10_000;
const BATCH = 10;

/** Cableado real del motor: base de datos y los envíos con su guarda de sandbox. */
export function defaultDeps(): Deps {
  return {
    now: () => new Date(),
    loadStep: queue.loadStep,
    isFlowActive: queue.isFlowActive,
    loadBooking: queue.loadBooking,
    flowTriggerType: queue.flowTriggerType,
    runStatus: queue.runStatus,
    runContext: queue.runContext,
    // Paso 3: el código del cliente solo corre con la bandera de plataforma encendida, y siempre en el sandbox WASM.
    runCode: async (input) =>
      codeJsEnabled() ? runSandboxedCode(input) : { ok: false, code: "code_js_disabled", message: "El bloque de código no está activado en esta instancia" },
    handoff: handoffConversation,
    enterReplyWait: (row, timeoutAt) => queue.enterReplyWait(row as queue.QueueRow, timeoutAt),
    resolveReplyWait: async (row, handle) =>
      (await queue.resolveReplyWait({ organizationId: row.organizationId, runId: row.runId!, handle })).resolved,
    timezone: businessTimezone,
    loadTarget: queue.loadTarget,
    openConversation: openConversationForAutomation,
    templateStatus: queue.templateStatus,
    // Nunca de IA (`aiGenerated`): lo escribió el dueño del negocio, no el agente.
    // 044: lo que envía un flujo NO es la «primera respuesta» de un operador: no avanza el lead de etapa.
    sendText: (input) => sendText({ ...input, automatico: true }),
    sendTemplate: (input) => sendTemplate({ ...input, automatico: true }),
    sendMedia: (input) => sendLibraryMedia({ ...input, automatico: true }),
    sendInteractive: (input) => sendInteractive({ ...input, automatico: true }),
    loadMedia: loadMediaFile,
    isOptedOut,
    recentAutomaticSends: queue.recentAutomaticSends,
    defer: (row, at, reason) => queue.defer(row as queue.QueueRow, at, reason),
    contactFacts,
    applyTag,
    moveContactToStage,
    waMessageIdOf: queue.waMessageIdOf,
    hasSuccessLog: queue.hasSuccessLog,
    writeLog: queue.writeLog,
    completeAndAdvance: (row, nextAt, opts) => queue.completeAndAdvance(row as queue.QueueRow, nextAt, opts),
    markFailed: (row, error) => queue.markFailed(row as queue.QueueRow, error),
    markCancelled: (row, reason) => queue.markCancelled(row as queue.QueueRow, reason),
    reschedule: (row, at, error) => queue.reschedule(row as queue.QueueRow, at, error),
  };
}

type State = { timer: NodeJS.Timeout | null; running: boolean };

// En globalThis porque en dev los módulos se evalúan más de una vez: dos temporizadores sobre la
// misma cola se pisarían (el candado evita duplicar envíos, pero no el trabajo doble).
const g = globalThis as unknown as { __voceroAutomationWorker?: State };
const state = (): State => (g.__voceroAutomationWorker ??= { timer: null, running: false });

/** Una pasada. Devuelve cuántas tareas tomó. */
export async function tickAutomations(
  now: Date = new Date(),
  deps: Deps = defaultDeps(),
  batch: number = BATCH
): Promise<number> {
  const s = state();
  if (s.running) return 0;
  s.running = true;
  try {
    await queue.failExhausted(now);
    const rows = await queue.claimDue(batch, now);
    for (const row of rows) {
      try {
        await processRow(row as Row, deps);
      } catch (err) {
        // `processRow` ya captura lo suyo; esto es la red última: una tarea rara no frena a las demás.
        console.error(`[automatizaciones] la tarea ${row.id} falló fuera del motor:`, err);
      }
    }
    return rows.length;
  } catch (err) {
    console.error("[automatizaciones] la pasada falló:", err);
    return 0;
  } finally {
    s.running = false;
  }
}

export function startAutomationWorker(): void {
  const s = state();
  if (s.timer) return;
  s.timer = setInterval(() => void tickAutomations(), INTERVAL_MS);
  // `unref` para que el temporizador no impida que el proceso termine.
  s.timer.unref?.();
}

export function stopAutomationWorker(): void {
  const s = state();
  if (s.timer) clearInterval(s.timer);
  s.timer = null;
}


/**
 * El barrido de cumpleaños corre al arrancar y cada rato, no «una vez al día»: es idempotente (una vez
 * por contacto, flujo y año), así que repetirlo es gratis, y a cambio no depende de que la app estuviera
 * encendida a una hora exacta ni de la zona horaria de cada negocio.
 */
const TRIGGER_INTERVAL_MS = 30 * 60_000;

type TriggerState = { timer: NodeJS.Timeout | null; running: boolean };
const gt = globalThis as unknown as { __voceroAutomationTriggers?: TriggerState };
const triggerState = (): TriggerState =>
  (gt.__voceroAutomationTriggers ??= { timer: null, running: false });

/** Una pasada del barrido. Nunca lanza. */
export async function tickTriggers(now: Date = new Date()): Promise<void> {
  const s = triggerState();
  if (s.running) return;
  s.running = true;
  try {
    const run = await runBirthdayTrigger(now);
    if (run.enqueued > 0) {
      console.log(`[automatizaciones] cumpleaños: ${run.enqueued} saludo(s) en cola`);
    }
    // Premios con vigencia que están por vencer: un aviso por premio y vencimiento (idempotente por llave).
    const expiring = await runExpiryReminders(now);
    if (expiring.enqueued > 0) console.log(`[automatizaciones] vencimiento de premios: ${expiring.enqueued} aviso(s) en cola`);
    // Canjes cuyo aviso pudo perderse entre el commit y la emisión (idempotente por la llave del evento).
    const reconciled = await reconcileRedemptions(now);
    if (reconciled.enqueued > 0) console.log(`[automatizaciones] canjes reconciliados: ${reconciled.enqueued} en cola`);
    // Envíos que fallaron en cualquier flujo: un aviso por flujo y día en la campanita.
    const failed = await runFailureAlerts(now);
    if (failed.alerts > 0) console.log(`[automatizaciones] ${failed.alerts} aviso(s) de envíos fallidos`);
    // Cumpleaños del Panel (módulo SALON): rescate automático de fin de mes y avisos de fallos en la campanita.
    if (salonEnabled()) {
      const watch = await runBirthdayMonitor(now);
      if (watch.autoLaunched > 0 || watch.alerts > 0) {
        console.log(`[cumpleaños] rescate automático: ${watch.autoLaunched} en cola · ${watch.alerts} aviso(s)`);
      }
      // Ciclo de recompra: recordatorio automático (apagado por defecto), una pasada por día y negocio.
      const repurchase = await runRepurchaseAuto(now);
      if (repurchase.enqueued > 0) console.log(`[recompra] recordatorio automático: ${repurchase.enqueued} en cola`);
      // Gastos fijos recurrentes: crea los del mes en curso (idempotente), aunque nadie abra Gastos.
      const recurring = await sweepExpenseRecurrences(now);
      if (recurring.created > 0) {
        console.log(`[gastos recurrentes] ${recurring.created} gasto(s) generado(s) en ${recurring.organizations} negocio(s)`);
      }
    }
  } catch (err) {
    console.error("[automatizaciones] el barrido de disparadores falló:", err);
  } finally {
    s.running = false;
  }
}

export function startTriggerScheduler(): void {
  const s = triggerState();
  if (s.timer) return;
  s.timer = setInterval(() => void tickTriggers(), TRIGGER_INTERVAL_MS);
  s.timer.unref?.();
}

export function stopTriggerScheduler(): void {
  const s = triggerState();
  if (s.timer) clearInterval(s.timer);
  s.timer = null;
}

/**
 * Campañas a un segmento (Segmentos, Paso 3): cada 30 s avanza un lote de cada campaña en curso. Lo que da el ritmo
 * (cuántos y cada cuánto) es la propia campaña (`next_batch_at`), no este temporizador: aquí solo se «mira el reloj».
 * Repetirlo es inocuo (el lote se reclama con un UPDATE condicional).
 */
const CAMPAIGN_INTERVAL_MS = 30_000;

type CampaignState = { timer: NodeJS.Timeout | null; running: boolean };
const gc = globalThis as unknown as { __voceroCampaignScheduler?: CampaignState };
const campaignState = (): CampaignState => (gc.__voceroCampaignScheduler ??= { timer: null, running: false });

/** Una pasada de campañas. Nunca lanza. */
export async function runCampaignTick(now: Date = new Date()): Promise<void> {
  const s = campaignState();
  if (s.running) return;
  s.running = true;
  try {
    const r = await tickCampanas(now);
    if (r.encolados > 0) console.log(`[campañas] ${r.encolados} envío(s) en cola de ${r.campanas} campaña(s)`);
  } catch (err) {
    console.error("[campañas] la pasada falló:", err);
  } finally {
    s.running = false;
  }
}

export function startCampaignScheduler(): void {
  const s = campaignState();
  if (s.timer) return;
  s.timer = setInterval(() => void runCampaignTick(), CAMPAIGN_INTERVAL_MS);
  s.timer.unref?.();
}

export function stopCampaignScheduler(): void {
  const s = campaignState();
  if (s.timer) clearInterval(s.timer);
  s.timer = null;
}
