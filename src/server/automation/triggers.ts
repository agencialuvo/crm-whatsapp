import type { BookingLinkRunContext } from "@/lib/booking-manage";
import {
  bookingCompletedDedupeKey,
  saleCompletedDedupeKey,
  bookingConfirmedDedupeKey,
  bookingCreatedDedupeKey,
  bookingNoShowDedupeKey,
  BIRTHDAY_TARGET_KEY,
  BIRTHDAY_VALID_UNTIL_KEY,
  birthdayDedupeKey,
  birthdaySendAt,
  birthdayTargetDate,
  birthdaysDueOn,
  leadCreatedDedupeKey,
  loyaltyFlowMatches,
  loyaltyRedeemDedupeKey,
  loyaltyRewardDedupeKey,
  loyaltyStampDedupeKey,
  parseTriggerConfig,
  splitISODate,
  stageDedupeKey,
  stageFlowMatches,
  stampFlowMatches,
  tagAddedDedupeKey,
  tagFlowMatches,
  BOOKING_ANCHOR_KEY,
} from "@/lib/automation";
import { birthdayValidUntilISO } from "@/lib/automation-dates";
import { OPEN_CHAT_KEY, chatlessReadiness, decideBirthdayReach, type ReachDecision } from "@/lib/automation-reach";
import type { LoyaltyMilestone } from "@/lib/db/schema";
import { addDaysISO, todayInTz } from "@/lib/time/slots";
import { emitAutomationEvent } from "@/server/automation/events";
import { automationsEnabled } from "@/server/automation/flag";
import { dbTriggerStore, type TriggerStore } from "@/server/automation/trigger-store";

/**
 * Automatizaciones — los disparadores: lo que llena `automation_queue` solo.
 *
 * - Cumpleaños: un barrido (`runBirthdayTrigger`) que corre al arrancar y cada rato; es idempotente
 *   (una vez por contacto, flujo y año), así que repetirlo o reiniciar la app no duplica nada.
 * - Cambio de etapa y lead nuevo: se llaman desde la única puerta del embudo (`stage-history.ts`),
 *   ya fuera de su transacción.
 *
 * Todo el orquestado es puro respecto del mundo: entra por `TriggerStore`, así las reglas se prueban
 * con dobles. Apagado (`AUTOMATIONS`) no hace nada y no consulta la base.
 */

export type BirthdayRun = {
  organizations: number;
  flows: number;
  contacts: number;
  enqueued: number;
  /** Clientes evaluados que NO recibieron el saludo (quedan «omitidos» en el historial con su motivo). */
  skipped: number;
};

/**
 * Encola, HOY (en la zona horaria de cada negocio), el saludo de cumpleaños de cada flujo `birthday`
 * activo: el de quien cumple años hoy o, si el flujo tiene `daysOffset` (-1, -2…), el de quien los cumple
 * dentro de esos días. Una organización que falla no frena a las demás.
 */
export async function runBirthdayTrigger(
  now: Date = new Date(),
  store: TriggerStore = dbTriggerStore
): Promise<BirthdayRun> {
  const run: BirthdayRun = { organizations: 0, flows: 0, contacts: 0, enqueued: 0, skipped: 0 };
  for (const organizationId of await store.listOrganizationIds()) {
    try {
      const flows = await store.activeFlows(organizationId, "birthday");
      if (flows.length === 0) continue;
      run.organizations += 1;

      // El día es el del NEGOCIO, no el del servidor: a las 23:00 en Lima ya es mañana en UTC.
      const timezone = await store.timezone(organizationId);
      const today = todayInTz(now, timezone);
      // Cada flujo mira un cumpleaños distinto según su `daysOffset` (0 = hoy, -1 = mañana…): los
      // contactos se piden una vez por fecha objetivo, no una vez por flujo.
      const byTarget = new Map<string, Awaited<ReturnType<TriggerStore["birthdayContacts"]>>>();

      for (const flow of flows) {
        run.flows += 1;
        const config = parseTriggerConfig(flow.triggerConfig);
        const target = birthdayTargetDate(today, config.daysOffset);
        let contacts = byTarget.get(target);
        if (!contacts) {
          contacts = await store.birthdayContacts(organizationId, birthdaysDueOn(target));
          byTarget.set(target, contacts);
          run.contacts += contacts.length;
        }
        // El saludo sale HOY a su hora, aunque el cumpleaños sea dentro de unos días.
        const sendAt = birthdaySendAt(today, config.hour, timezone);
        if (!sendAt) continue;
        // Una vez por contacto, flujo y cumpleaños: el año es el del cumpleaños (el 31 de dic. un
        // saludo «1 día antes» es del cumpleaños del 1 de ene. del año que viene).
        const { year } = splitISODate(target);
        const dedupeKey = birthdayDedupeKey(year);
        const validUntil = birthdayValidUntilISO(target, config);
        // Si el flujo sirve para abrir un chat (solo plantillas aprobadas) se calcula una vez, y solo si hace falta.
        let readiness: ReturnType<typeof chatlessReadiness> | null = null;
        // Un flujo que solo etiqueta no abre ningún chat: corre también para quien no tiene (ni número). Los del
        // Laboratorio ya no vienen en `birthdayContacts`; la baja sigue como estaba.
        const tagOnly = (await store.isTagOnlyFlow?.(organizationId, flow.id)) ?? false;
        for (const candidate of contacts) {
          let decision: ReachDecision =
            tagOnly && !candidate.hasChat && !candidate.optedOut
              ? { action: "enqueue", openChat: false }
              : decideBirthdayReach({ candidate, readiness: { ok: true } });
          if (decision.action === "enqueue" && decision.openChat) {
            readiness ??= store.sendPlan
              ? chatlessReadiness(await store.sendPlan(organizationId, flow.id))
              : { ok: false, reason: "needs_template" };
            decision = decideBirthdayReach({ candidate, readiness });
          }
          if (decision.action === "skip") {
            run.skipped += 1;
            await store.logSkip?.({
              organizationId,
              flowId: flow.id,
              contactId: candidate.id,
              skipKey: dedupeKey,
              reason: decision.reason,
              detail: { birthday: target, sendAt: sendAt.toISOString() },
            });
            continue;
          }
          const inserted = await store.enqueueFirstStep({
            organizationId,
            flowId: flow.id,
            contactId: candidate.id,
            // Si el barrido llega después de esa hora (la app arrancó tarde), queda vencida y sale al
            // instante: un saludo tarde, el mismo día, vale más que ninguno.
            scheduledFor: sendAt,
            dedupeKey,
            // Sin chat: el motor abre la conversación con la plantilla (y solo con plantilla).
            // `birthdayTarget`/`birthdayValidUntil`: el cumpleaños que saluda y hasta cuándo vale el beneficio (`{{vigencia}}`).
            context: {
              [BIRTHDAY_TARGET_KEY]: target,
              ...(validUntil ? { [BIRTHDAY_VALID_UNTIL_KEY]: validUntil } : {}),
              ...(decision.openChat ? { [OPEN_CHAT_KEY]: true } : {}),
            },
          });
          if (inserted) run.enqueued += 1;
        }

        // El día anterior: si el barrido no corrió (la app estuvo detenida todo el día), quien debía recibir el saludo
        // queda «omitido» con ese motivo. No se envía tarde; desde «Envíos pendientes» se ve a quién le faltó.
        if (store.logSkipIfUntouched) {
          const yesterday = addDaysISO(today, -1);
          const yTarget = birthdayTargetDate(yesterday, config.daysOffset);
          const ySendAt = birthdaySendAt(yesterday, config.hour, timezone);
          // Solo si el flujo ya existía a esa hora; nunca pisa un motivo ni una ejecución registrados.
          if (ySendAt && (!flow.createdAt || flow.createdAt.getTime() < ySendAt.getTime())) {
            const yKey = birthdayDedupeKey(splitISODate(yTarget).year);
            for (const candidate of await store.birthdayContacts(organizationId, birthdaysDueOn(yTarget))) {
              if (candidate.optedOut) continue;
              await store.logSkipIfUntouched({
                organizationId,
                flowId: flow.id,
                contactId: candidate.id,
                skipKey: yKey,
                reason: "missed_day",
                detail: { birthday: yTarget, sendAt: ySendAt.toISOString() },
              });
            }
          }
        }
      }
    } catch (err) {
      console.error(`[automatizaciones] el barrido de cumpleaños falló en ${organizationId}:`, err);
    }
  }
  return run;
}

type LeadEvent = { organizationId: string; leadId: string; contactId: string };

/**
 * Un lead entró a una etapa: encola el primer paso de cada flujo `stage_changed` activo que reaccione
 * a ella. Una vez por lead y etapa (ir y volver no repite el mensaje). Nunca lanza: lo llama la
 * puerta del embudo y un fallo aquí no puede costar el movimiento del lead.
 *
 * Excepción: un flujo que SOLO etiqueta corre en CADA entrada, o al volver a una etapa las etiquetas quedarían
 * desfasadas. No hay bucle posible: ni `set_stage` ni `add_tag` de un flujo emiten eventos.
 */
export async function onLeadStageChanged(
  input: LeadEvent & { toStageId: string },
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled()) return 0;
  try {
    const key = stageDedupeKey(input.leadId, input.toStageId);
    const tagOnly = new Set<string>();
    if (store.isTagOnlyFlow) {
      for (const flow of await store.activeFlows(input.organizationId, "stage_changed")) {
        if (await store.isTagOnlyFlow(input.organizationId, flow.id)) tagOnly.add(flow.id);
      }
    }
    const entry = `${key}:${now().getTime()}`;
    return await emitAutomationEvent(
      {
        organizationId: input.organizationId,
        trigger: "stage_changed",
        contactId: input.contactId,
        dedupeKey: key,
        dedupeKeyFor: (f) => (tagOnly.has(f.id) ? entry : key),
        matches: (f) => stageFlowMatches(parseTriggerConfig(f.triggerConfig), input.toStageId),
      },
      store,
      now
    );
  } catch (err) {
    console.error("[automatizaciones] el disparador de cambio de etapa falló:", err);
    return 0;
  }
}

/** Nació un lead: encola el primer paso de cada flujo `lead_created` activo. Una vez por lead. Nunca lanza. */
export async function onLeadCreated(
  input: LeadEvent,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled()) return 0;
  try {
    return await emitAutomationEvent(
      {
        organizationId: input.organizationId,
        trigger: "lead_created",
        contactId: input.contactId,
        dedupeKey: leadCreatedDedupeKey(input.leadId),
      },
      store,
      now
    );
  } catch (err) {
    console.error("[automatizaciones] el disparador de lead nuevo falló:", err);
    return 0;
  }
}

/**
 * Se le asignó una etiqueta a un contacto: arranca cada flujo `tag_added` activo que reaccione a ella. La llave lleva la
 * hora de la asignación: quitarla y volver a ponerla rearma el flujo; el mismo aviso dos veces no lo duplica.
 * Nunca lanza (lo llama `assignTag` y un fallo aquí no puede costar la asignación). Quien la llama decide si el
 * evento aplica: una etiqueta puesta por una automatización NO lo emite (anti-bucle, como `set_stage`).
 */
export async function onTagAdded(
  input: { organizationId: string; contactId: string; tagId: string; assignedAt: Date },
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled()) return 0;
  try {
    return await emitAutomationEvent(
      {
        organizationId: input.organizationId,
        trigger: "tag_added",
        contactId: input.contactId,
        dedupeKey: tagAddedDedupeKey(input.tagId, input.assignedAt),
        context: { tagId: input.tagId },
        matches: (f) => tagFlowMatches(parseTriggerConfig(f.triggerConfig), input.tagId),
      },
      store,
      now
    );
  } catch (err) {
    console.error("[automatizaciones] el disparador de etiqueta falló:", err);
    return 0;
  }
}

/** Lo que se sabe de un premio desbloqueado: viaja en el `context` de la ejecución. */
export type LoyaltyUnlockInput = {
  organizationId: string;
  contactId: string;
  /** El movimiento de sellos que cruzó el hito (`loyalty_transaction.id`): con el hito, la llave de idempotencia. */
  transactionId: string;
  currentStamps: number;
  unlocked: readonly LoyaltyMilestone[];
  /** Hasta qué día vale cada premio recién desbloqueado (`AAAA-MM-DD`), por sellos del hito; sin entrada = no vence. */
  expiresOnByStamps?: Readonly<Record<number, string | null | undefined>>;
};

/**
 * Un cliente desbloqueó uno o más premios. DEBE llamarse DESPUÉS del commit de la transacción que sumó el sello (el
 * mensaje no puede salir por un sello que luego se deshace). Arranca cada flujo `loyalty_reward_unlocked` activo, una
 * vez por premio cruzado, con el detalle del hito en `context.loyalty`. Nunca lanza.
 */
export async function onLoyaltyRewardUnlocked(
  input: LoyaltyUnlockInput,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled() || input.unlocked.length === 0) return 0;
  let started = 0;
  for (const m of input.unlocked) {
    try {
      started += await emitAutomationEvent(
        {
          organizationId: input.organizationId,
          trigger: "loyalty_reward_unlocked",
          contactId: input.contactId,
          dedupeKey: loyaltyRewardDedupeKey(input.transactionId, m.stamps),
          context: {
            loyalty: {
              milestoneStamps: m.stamps,
              title: m.title,
              rewardType: m.rewardType,
              ...(m.discountPercentage !== undefined ? { discountPercentage: m.discountPercentage } : {}),
              currentStamps: input.currentStamps,
              transactionId: input.transactionId,
              ...(input.expiresOnByStamps?.[m.stamps] ? { expiresOn: input.expiresOnByStamps[m.stamps] } : {}),
            },
          },
          matches: (f) => loyaltyFlowMatches(parseTriggerConfig(f.triggerConfig), m.stamps),
        },
        store,
        now
      );
    } catch (err) {
      console.error("[automatizaciones] el disparador de premio de fidelidad falló:", err);
    }
  }
  return started;
}

/** Un premio canjeado: lo que se sabe del canje (viaja en `context.loyalty`, la misma forma que el premio desbloqueado). */
export type LoyaltyRedeemInput = {
  organizationId: string;
  contactId: string;
  /** El movimiento de canje (`loyalty_transaction.id`): la llave de idempotencia y lo que cancela anular la venta. */
  transactionId: string;
  /** Sellos de la tarjeta DESPUÉS de canjear. */
  currentStamps: number;
  redeemed: Pick<LoyaltyMilestone, "stamps" | "title" | "rewardType" | "discountPercentage">;
  /** Solo la reconciliación: un flujo creado DESPUÉS del canje no reacciona a un canje que ya había pasado. */
  onlyFlowsCreatedAtOrBefore?: Date;
};

/**
 * Un cliente canjeó un premio (en Caja o a mano). DEBE llamarse DESPUÉS del commit del canje: ningún mensaje sale por un canje
 * que luego se deshace (y si la venta se anula después, `reverseSaleRedemption` cancela lo que quedaba pendiente con la llave
 * `loyalty_redeem:<movimiento>`). Arranca cada flujo `loyalty_reward_redeemed` activo (acotado por `stamps`), una vez por canje,
 * con el hito en `context.loyalty` (`{{premio}}`, `{{descuento}}`, `{{sellos}}`; `{{vence}}` sale vacío: ya se entregó). Nunca lanza.
 */
export async function onLoyaltyRewardRedeemed(
  input: LoyaltyRedeemInput,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled()) return 0;
  const m = input.redeemed;
  try {
    return await emitAutomationEvent(
      {
        organizationId: input.organizationId,
        trigger: "loyalty_reward_redeemed",
        contactId: input.contactId,
        dedupeKey: loyaltyRedeemDedupeKey(input.transactionId),
        context: {
          loyalty: {
            milestoneStamps: m.stamps,
            title: m.title,
            rewardType: m.rewardType,
            ...(m.discountPercentage !== undefined ? { discountPercentage: m.discountPercentage } : {}),
            currentStamps: input.currentStamps,
            transactionId: input.transactionId,
          },
        },
        matches: (f) =>
          loyaltyFlowMatches(parseTriggerConfig(f.triggerConfig), m.stamps) &&
          (!input.onlyFlowsCreatedAtOrBefore || (!!f.createdAt && f.createdAt <= input.onlyFlowsCreatedAtOrBefore)),
      },
      store,
      now
    );
  } catch (err) {
    console.error("[automatizaciones] el disparador de canje de fidelidad falló:", err);
    return 0;
  }
}

/** Un sello ganado: lo que se sabe de la tarjeta tras sumarlo (viaja en el `context` de la ejecución). */
export type LoyaltyStampInput = {
  organizationId: string;
  contactId: string;
  /** El movimiento que sumó el sello (`loyalty_transaction.id`): la llave de idempotencia. */
  transactionId: string;
  /** Sellos de la tarjeta DESPUÉS de sumar. */
  currentStamps: number;
  /** Cuántos sumó este movimiento (un cobro suma 1). */
  stampsAdded: number;
  /** Su próximo premio (null si ya los alcanzó todos) y cuántos sellos le faltan. */
  nextMilestone: Pick<LoyaltyMilestone, "stamps" | "title" | "rewardType" | "discountPercentage"> | null;
  stampsToNext: number | null;
};

/**
 * Un cliente ganó un sello (cruce o no un premio). DEBE llamarse DESPUÉS del commit de la transacción que lo sumó. Arranca cada
 * flujo `loyalty_stamp_earned` activo cuyo filtro (`stamps` exacto / `minStamps`) coincida con los sellos de la tarjeta, una
 * sola vez por movimiento. El contexto usa la misma clave `loyalty` que el premio, sin los campos del hito: no interfiere con
 * `loyalty_reward_unlocked`. Nunca lanza.
 */
export async function onLoyaltyStampEarned(
  input: LoyaltyStampInput,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled() || input.stampsAdded <= 0) return 0;
  try {
    return await emitAutomationEvent(
      {
        organizationId: input.organizationId,
        trigger: "loyalty_stamp_earned",
        contactId: input.contactId,
        dedupeKey: loyaltyStampDedupeKey(input.transactionId),
        context: {
          loyalty: {
            currentStamps: input.currentStamps,
            stampsAdded: input.stampsAdded,
            stampsToNext: input.stampsToNext,
            nextMilestone: input.nextMilestone
              ? {
                  stamps: input.nextMilestone.stamps,
                  title: input.nextMilestone.title,
                  rewardType: input.nextMilestone.rewardType,
                  ...(input.nextMilestone.discountPercentage !== undefined ? { discountPercentage: input.nextMilestone.discountPercentage } : {}),
                }
              : null,
            transactionId: input.transactionId,
          },
        },
        matches: (f) => stampFlowMatches(parseTriggerConfig(f.triggerConfig), input.currentStamps),
      },
      store,
      now
    );
  } catch (err) {
    console.error("[automatizaciones] el disparador de sello ganado falló:", err);
    return 0;
  }
}

/* ─── Citas ─── */

export type BookingEvent = {
  organizationId: string;
  bookingId: string;
  /** Un bloqueo de agenda no tiene contacto: no dispara nada. */
  contactId: string | null;
  scheduledAt: Date;
  /** Una cita del Laboratorio (sandbox) jamás dispara nada. */
  isTest?: boolean;
  /** Paso 3: los datos de una cita por enlace (`{{evento}}`, `{{enlace_gestion}}`…); ver `bookingLinkContextFor`. */
  linkContext?: BookingLinkRunContext | null;
};

/** Emite el evento de cita: arranca cada flujo de ese disparador, anclado a la cita. */
async function enqueueBookingFlows(
  input: BookingEvent,
  triggerType: "booking_created" | "booking_confirmed" | "booking_no_show" | "booking_completed",
  dedupeKey: string,
  store: TriggerStore,
  now: () => Date
): Promise<number> {
  if (input.isTest || !input.contactId) return 0;
  return emitAutomationEvent(
    {
      organizationId: input.organizationId,
      trigger: triggerType,
      contactId: input.contactId,
      dedupeKey,
      bookingId: input.bookingId,
      // Paso 3: quien reservó por el enlace aún no tiene chat; si el flujo es de plantillas aprobadas se le abre.
      allowOpenChat: !!input.linkContext,
      // Bloque 3 — La hora a la que queda anclada la ejecución: el motor la compara antes de cada paso
      // (`bookingAnchorGuard`) y cancela si la cita se movió y la cancelación inmediata no alcanzó.
      context: {
        [BOOKING_ANCHOR_KEY]: input.scheduledAt.toISOString(),
        ...(input.linkContext ? { bookingLink: input.linkContext } : {}),
      },
    },
    store,
    now
  );
}

/**
 * Se agendó una cita: arranca cada flujo `booking_created` activo. La llave lleva la hora, así que un
 * reintento no duplica y una reprogramación (otra hora) rearma el flujo. Nunca lanza: lo llama la agenda y
 * un fallo aquí no puede costar la cita.
 */
export async function onBookingCreated(
  input: BookingEvent,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled()) return 0;
  try {
    return await enqueueBookingFlows(input, "booking_created", bookingCreatedDedupeKey(input.bookingId, input.scheduledAt), store, now);
  } catch (err) {
    console.error("[automatizaciones] el disparador de cita creada falló:", err);
    return 0;
  }
}

/** Se confirmó la asistencia: arranca cada flujo `booking_confirmed` activo. Nunca lanza. */
export async function onBookingConfirmed(
  input: BookingEvent,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled()) return 0;
  try {
    return await enqueueBookingFlows(input, "booking_confirmed", bookingConfirmedDedupeKey(input.bookingId, input.scheduledAt), store, now);
  } catch (err) {
    console.error("[automatizaciones] el disparador de cita confirmada falló:", err);
    return 0;
  }
}

/**
 * El cliente no llegó: cancela lo que quedaba pendiente de esa cita (los recordatorios ya no tienen
 * sentido) y arranca cada flujo `booking_no_show` activo. Nunca lanza.
 */
export async function onBookingNoShow(
  input: BookingEvent,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled()) return 0;
  try {
    // Los recordatorios ya no tienen sentido; la tarea del propio flujo de no-show NO se toca (así marcar dos
    // veces «No asistió» no cancela el mensaje que acaba de encolarse).
    await store.cancelPendingForBooking(input.organizationId, input.bookingId, "booking_no_show", {
      exceptTrigger: "booking_no_show",
    });
    return await enqueueBookingFlows(input, "booking_no_show", bookingNoShowDedupeKey(input.bookingId), store, now);
  } catch (err) {
    console.error("[automatizaciones] el disparador de no-show falló:", err);
    return 0;
  }
}

/**
 * La cita se cerró como REALIZADA (marcada en la Agenda o cobrada en Caja): lo que quedaba pendiente de esa cita (los
 * recordatorios) ya no tiene sentido y se cancela —menos las tareas de los propios flujos `booking_completed`—, y arranca cada
 * flujo `booking_completed` activo, una sola vez por cita. DEBE llamarse DESPUÉS del commit. Nunca lanza.
 */
export async function onBookingCompleted(
  input: BookingEvent,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled()) return 0;
  try {
    await store.cancelPendingForBooking(input.organizationId, input.bookingId, "booking_completed", {
      exceptTrigger: "booking_completed",
    });
    return await enqueueBookingFlows(input, "booking_completed", bookingCompletedDedupeKey(input.bookingId), store, now);
  } catch (err) {
    console.error("[automatizaciones] el disparador de cita realizada falló:", err);
    return 0;
  }
}

/** Una venta cobrada: lo que se sabe de ella (viaja en `context.sale` de la ejecución). */
export type SaleCompletedInput = {
  organizationId: string;
  saleId: string;
  /** Sin cliente identificado («Cliente de mostrador») no hay a quién escribirle: no dispara nada. */
  contactId: string | null;
  amountCents: number;
  paymentMethod: string | null;
  /** Lo vendido, en una frase. */
  itemName: string | null;
  /** La cita que se cobró, si la venta nació de una. */
  bookingId: string | null;
};

/**
 * Se cobró una venta en Caja (con o sin tarjeta de fidelidad, cruce o no un premio). DEBE llamarse DESPUÉS del commit de la
 * venta (el mensaje no puede salir por un cobro que luego se deshace). Arranca cada flujo `sale_completed` activo, una sola vez
 * por venta. A propósito NO lleva `bookingId` en la ejecución: la cita ya está «realizada» y la guardia de citas la descartaría;
 * el id viaja en `context.sale`. `serviceName` alimenta `{{servicio}}`. Nunca lanza.
 */
export async function onSaleCompleted(
  input: SaleCompletedInput,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled() || !input.contactId) return 0;
  try {
    return await emitAutomationEvent(
      {
        organizationId: input.organizationId,
        trigger: "sale_completed",
        contactId: input.contactId,
        dedupeKey: saleCompletedDedupeKey(input.saleId),
        context: {
          ...(input.itemName ? { serviceName: input.itemName } : {}),
          sale: {
            saleId: input.saleId,
            amountCents: input.amountCents,
            paymentMethod: input.paymentMethod,
            itemName: input.itemName,
            bookingId: input.bookingId,
          },
        },
      },
      store,
      now
    );
  } catch (err) {
    console.error("[automatizaciones] el disparador de venta cobrada falló:", err);
    return 0;
  }
}

/**
 * La cita cambió de hora: lo pendiente estaba anclado a la hora vieja, así que se cancela y se rearma
 * `booking_created` con la hora nueva. Nunca lanza.
 */
export async function onBookingRescheduled(
  input: BookingEvent,
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled,
  now: () => Date = () => new Date()
): Promise<number> {
  if (!enabled()) return 0;
  try {
    await store.cancelPendingForBooking(input.organizationId, input.bookingId, "booking_rescheduled");
  } catch (err) {
    console.error("[automatizaciones] no se pudo cancelar lo pendiente de la cita movida:", err);
  }
  return onBookingCreated(input, store, enabled, now);
}

/**
 * La cita terminó (cancelada o realizada): lo que quedaba pendiente ya no aplica. Nunca lanza.
 * `reason` queda en la tarea cancelada.
 */
export async function onBookingClosed(
  input: { organizationId: string; bookingId: string },
  reason: "booking_cancelled" | "booking_completed",
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled
): Promise<number> {
  if (!enabled()) return 0;
  try {
    return await store.cancelPendingForBooking(input.organizationId, input.bookingId, reason);
  } catch (err) {
    console.error("[automatizaciones] no se pudo cancelar lo pendiente de la cita:", err);
    return 0;
  }
}
