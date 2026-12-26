import { and, eq, inArray, or, sql } from "drizzle-orm";
import { analyzeSendPlan, skipReasonText, type BirthdayCandidate, type SendPlan, type SkipReason } from "@/lib/automation-reach";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { businessTimezone } from "@/server/analytics/period";
import { ensureEdges, entryStepId } from "@/server/automation/graph";

/**
 * Automatizaciones — la capa de base de datos de los disparadores (`triggers.ts` decide qué hacer;
 * esto lee y escribe). Toda consulta de dominio pasa por `scoped()`.
 */

export type FlowRef = {
  id: string;
  organizationId: string;
  triggerConfig: unknown;
  createdAt?: Date;
};

/** Un cliente que el disparador evaluó y NO recibió el flujo. Se guarda una vez por flujo, cliente y disparo. */
export type SkipInput = {
  organizationId: string;
  flowId: string;
  contactId: string;
  /** La llave del disparo («birthday:2026», «ad_referral:campaign:…»). */
  skipKey: string;
  reason: SkipReason;
  /** Datos para entender la omisión (fecha del saludo, horas desde el último mensaje…). */
  detail?: Record<string, unknown>;
};

export type EnqueueInput = {
  organizationId: string;
  flowId: string;
  contactId: string;
  scheduledFor: Date;
  /** Llave de idempotencia: la misma llave para el mismo contacto y flujo no se encola dos veces. */
  dedupeKey: string;
  /** Disparadores de cita: la cita que origina la tarea (viaja con el flujo). */
  bookingId?: string | null;
  /** Datos estables del arranque que se guardan en `automation_run.context` (anuncio, servicio…). */
  context?: Record<string, unknown>;
  /**
   * Otras llaves que cuentan como «ya lo recibió» para el mismo flujo y contacto (un anuncio y su campaña: si el flujo
   * pasó de «por anuncio» a «por campaña», quien ya lo recibió por el anuncio no lo recibe otra vez).
   */
  equivalentKeys?: string[];
};

/** Lo que el orquestador necesita del mundo; en las pruebas se sustituye por dobles. */
export type TriggerStore = {
  listOrganizationIds(): Promise<string[]>;
  activeFlows(
    organizationId: string,
    triggerType: (typeof schema.automationFlow.$inferSelect)["triggerType"]
  ): Promise<FlowRef[]>;
  timezone(organizationId: string): Promise<string>;
  /**
   * Los clientes cuyo cumpleaños es alguno de esos (día, mes), con o sin chat: quién tiene chat real, quién se dio de
   * baja y a quién se le podría abrir el chat. Nunca un contacto del Laboratorio.
   */
  birthdayContacts(organizationId: string, due: { day: number; month: number }[]): Promise<BirthdayCandidate[]>;
  /** Registra una omisión (idempotente). Opcional: sin él no se registra. */
  logSkip?(input: SkipInput): Promise<void>;
  /**
   * Registra una omisión SOLO si ese disparo no dejó nada (ni ejecución ni otra omisión): para el día que el barrido no
   * corrió. Nunca pisa un motivo ya registrado. Opcional.
   */
  logSkipIfUntouched?(input: SkipInput): Promise<boolean>;
  /** Qué envía el flujo y cuál es su primer envío (para decidir si se puede abrir el chat o si cabe en la ventana). */
  sendPlan?(organizationId: string, flowId: string): Promise<SendPlan>;
  /** El último mensaje del cliente en su chat real (`null` si nunca escribió). */
  lastInboundAt?(organizationId: string, contactId: string): Promise<Date | null>;
  hasRealConversation(organizationId: string, contactId: string): Promise<boolean>;
  /**
   * ¿El flujo solo etiqueta (sin envíos, esperas ni otras acciones)? Repetirlo es inocuo. Opcional: sin él, ningún
   * flujo cuenta como tal.
   */
  isTagOnlyFlow?(organizationId: string, flowId: string): Promise<boolean>;
  /** ¿Es un contacto del Laboratorio? Opcional: sin él nadie queda eximido de tener chat real. */
  isLabContact?(organizationId: string, contactId: string): Promise<boolean>;
  /**
   * Paso 3 de enlaces de reserva: de un contacto SIN chat, si se dio de baja y si tiene un número al que abrirle el chat
   * (nunca uno del Laboratorio). Opcional: sin él, un contacto sin chat sigue omitido.
   */
  chatCandidate?(organizationId: string, contactId: string): Promise<{ optedOut: boolean; canOpenChat: boolean }>;
  /**
   * Encola el primer paso del flujo. `true` si insertó; `false` si ya estaba encolado, el flujo no tiene pasos o ya
   * hay una ejecución de ese flujo y contacto con alguna de las `equivalentKeys`.
   */
  enqueueFirstStep(input: EnqueueInput): Promise<boolean>;
  /**
   * Cancela las tareas PENDIENTES de una cita (cancelada, reprogramada, cerrada). Devuelve cuántas.
   * `exceptTrigger` deja en paz los flujos de ese disparador: al marcar «No asistió» se cancelan los
   * recordatorios, pero no la tarea del propio flujo de no-show (ni al repetir la marca).
   */
  cancelPendingForBooking(
    organizationId: string,
    bookingId: string,
    reason: string,
    opts?: { exceptTrigger?: string }
  ): Promise<number>;
};

export const dbTriggerStore: TriggerStore = {
  async listOrganizationIds() {
    // Las organizaciones no son una tabla de dominio con tenant: es la lista de a quién recorrer.
    const rows = await getDb().select({ id: schema.organization.id }).from(schema.organization);
    return rows.map((r) => r.id);
  },

  async activeFlows(organizationId, triggerType) {
    const f = schema.automationFlow;
    return getDb()
      .select({
        id: f.id,
        organizationId: f.organizationId,
        triggerConfig: f.triggerConfig,
        createdAt: f.createdAt,
      })
      .from(f)
      .where(scoped(f.organizationId, organizationId, eq(f.triggerType, triggerType), eq(f.active, true)));
  },

  timezone: businessTimezone,

  async birthdayContacts(organizationId, due) {
    if (due.length === 0) return [];
    const c = schema.contact;
    // Todos los cumpleañeros, con y sin chat: quien no tiene chat ya no desaparece en silencio (queda «omitido» con su
    // motivo, o se le abre el chat si el flujo lo permite). Un contacto con un chat del Laboratorio jamás cuenta.
    const rows = await getDb()
      .select({
        id: c.id,
        optedOut: sql<boolean>`${c.optedOutAt} is not null`,
        canOpenChat: sql<boolean>`(${c.phone} is not null and ${c.phone} <> '') or (${c.waIdentity} is not null and ${c.waIdentity} not like 'bsuid:%')`,
        // `"contact"."id"` escrito completo: dentro de la subconsulta, un `"id"` suelto sería el de la conversación.
        hasChat: sql<boolean>`exists (select 1 from "conversation" cv where cv."organization_id" = ${organizationId} and cv."contact_id" = "contact"."id" and cv."channel" = 'whatsapp' and cv."is_test" = false)`,
      })
      .from(c)
      .where(
        scoped(
          c.organizationId,
          organizationId,
          or(...due.map((d) => and(eq(c.birthdayDay, d.day), eq(c.birthdayMonth, d.month)))),
          sql`not exists (select 1 from "conversation" cv where cv."organization_id" = ${organizationId} and cv."contact_id" = "contact"."id" and cv."is_test" = true)`
        )
      );
    return rows.map((r) => ({
      id: r.id,
      hasChat: !!r.hasChat,
      optedOut: !!r.optedOut,
      canOpenChat: !!r.canOpenChat,
    }));
  },

  async logSkip(input) {
    const l = schema.automationExecutionLog;
    await getDb()
      .insert(schema.automationExecutionLog)
      .values({
        id: newId("automationExecutionLog"),
        organizationId: input.organizationId,
        flowId: input.flowId,
        contactId: input.contactId,
        stepId: null,
        queueId: null,
        status: "skipped",
        skipKey: input.skipKey,
        metadata: { reason: input.reason, reasonText: skipReasonText(input.reason), skipKey: input.skipKey, ...(input.detail ?? {}) },
      })
      // Una línea por flujo, cliente y disparo; si el motivo cambia (p. ej. se activó la opción tarde) vale el último.
      .onConflictDoUpdate({
        target: [l.organizationId, l.flowId, l.contactId, l.skipKey],
        targetWhere: sql`${l.status} = 'skipped'`,
        set: { metadata: sql`excluded.metadata` },
      });
  },

  async logSkipIfUntouched(input) {
    const metadata = JSON.stringify({ reason: input.reason, reasonText: skipReasonText(input.reason), skipKey: input.skipKey, ...(input.detail ?? {}) });
    const rows = [...(await getDb().execute(sql`
      insert into "automation_execution_log" ("id", "organization_id", "flow_id", "contact_id", "step_id", "queue_id", "status", "skip_key", "metadata")
      select ${newId("automationExecutionLog")}, ${input.organizationId}, ${input.flowId}, ${input.contactId}, null, null, 'skipped', ${input.skipKey}, ${metadata}::jsonb
      where not exists (
        select 1 from "automation_run" r
        where r."organization_id" = ${input.organizationId} and r."flow_id" = ${input.flowId} and r."contact_id" = ${input.contactId} and r."dedupe_key" = ${input.skipKey}
      )
      on conflict do nothing
      returning "id"`))];
    return rows.length > 0;
  },

  async sendPlan(organizationId, flowId) {
    const db = getDb();
    await ensureEdges(organizationId, flowId);
    const entry = await entryStepId(db, organizationId, flowId);
    const s = schema.automationStep;
    const e = schema.automationEdge;
    const t = schema.template;
    const [steps, edges, templates] = await Promise.all([
      db.select({ id: s.id, stepType: s.stepType, config: s.config }).from(s).where(scoped(s.organizationId, organizationId, eq(s.flowId, flowId))),
      db
        .select({ sourceStepId: e.sourceStepId, targetStepId: e.targetStepId, sourceHandle: e.sourceHandle })
        .from(e)
        .where(scoped(e.organizationId, organizationId, eq(e.flowId, flowId))),
      db.select({ id: t.id, status: t.status }).from(t).where(scoped(t.organizationId, organizationId)),
    ]);
    const approved = new Set(templates.filter((x) => x.status === "approved").map((x) => x.id));
    return analyzeSendPlan(steps, edges, entry, (id) => approved.has(id));
  },

  async lastInboundAt(organizationId, contactId) {
    const cv = schema.conversation;
    const [row] = await getDb()
      .select({ at: cv.lastInboundAt })
      .from(cv)
      .where(scoped(cv.organizationId, organizationId, eq(cv.contactId, contactId), eq(cv.channel, "whatsapp"), eq(cv.isTest, false)))
      .limit(1);
    return row?.at ?? null;
  },

  async hasRealConversation(organizationId, contactId) {
    const cv = schema.conversation;
    const [row] = await getDb()
      .select({ id: cv.id })
      .from(cv)
      .where(
        scoped(
          cv.organizationId,
          organizationId,
          eq(cv.contactId, contactId),
          eq(cv.channel, "whatsapp"),
          eq(cv.isTest, false)
        )
      )
      .limit(1);
    return !!row;
  },

  async isLabContact(organizationId, contactId) {
    const cv = schema.conversation;
    const [row] = await getDb()
      .select({ id: cv.id })
      .from(cv)
      .where(scoped(cv.organizationId, organizationId, eq(cv.contactId, contactId), eq(cv.isTest, true)))
      .limit(1);
    return !!row;
  },

  async chatCandidate(organizationId, contactId) {
    const c = schema.contact;
    const [contact] = await getDb()
      .select({ phone: c.phone, waIdentity: c.waIdentity, optedOutAt: c.optedOutAt })
      .from(c)
      .where(scoped(c.organizationId, organizationId, eq(c.id, contactId)))
      .limit(1);
    if (!contact) return { optedOut: false, canOpenChat: false };
    const reachable = !!contact.phone?.trim() || (!!contact.waIdentity && !contact.waIdentity.startsWith("bsuid:"));
    const lab = await dbTriggerStore.isLabContact!(organizationId, contactId);
    return { optedOut: !!contact.optedOutAt, canOpenChat: reachable && !lab };
  },

  async isTagOnlyFlow(organizationId, flowId) {
    const s = schema.automationStep;
    const steps = await getDb()
      .select({ stepType: s.stepType })
      .from(s)
      .where(scoped(s.organizationId, organizationId, eq(s.flowId, flowId)));
    const tags = ["add_tag", "remove_tag"];
    const harmless = [...tags, "condition", "switch", "end_flow"];
    return steps.some((x) => tags.includes(x.stepType)) && steps.every((x) => harmless.includes(x.stepType));
  },

  /**
   * Arranca una ejecución del flujo para el contacto: crea el `run` y encola su primer paso, en UNA transacción.
   * Idempotente a dos niveles: el índice único del `run` (org, flujo, contacto, llave) y el de la cola. Si la
   * tarea inicial choca (una llave de antes de los `run`), el `run` recién creado se borra: no quedan huérfanos.
   */
  async enqueueFirstStep(input) {
    const db = getDb();
    // Un flujo anterior a las aristas se cura aquí (lectura perezosa); no cambia nada si ya las tiene.
    await ensureEdges(input.organizationId, input.flowId);
    // El primero en el orden del lienzo: el mismo criterio con que el worker elige el siguiente.
    const first = await entryStepId(db, input.organizationId, input.flowId);
    if (!first) return false;

    return db.transaction(async (tx) => {
      const run = schema.automationRun;
      const others = (input.equivalentKeys ?? []).filter((k) => k !== input.dedupeKey);
      if (others.length > 0) {
        // Dos disparos del mismo cliente y flujo con llaves distintas (anuncio y campaña) se serializan aquí: el segundo ve al primero.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${input.organizationId}|${input.flowId}|${input.contactId}`}))`);
        const [prior] = await tx
          .select({ id: run.id })
          .from(run)
          .where(
            scoped(run.organizationId, input.organizationId, eq(run.flowId, input.flowId), eq(run.contactId, input.contactId), inArray(run.dedupeKey, others))
          )
          .limit(1);
        if (prior) return false;
      }
      const runId = newId("automationRun");
      const future = input.scheduledFor.getTime() > Date.now();
      // El índice único decide: dos disparos simultáneos del mismo evento crean un solo `run`.
      const createdRun = await tx
        .insert(run)
        .values({
          id: runId,
          organizationId: input.organizationId,
          flowId: input.flowId,
          contactId: input.contactId,
          status: future ? "waiting" : "running",
          waitingFor: future ? "time" : null,
          currentStepId: first,
          context: { ...(input.bookingId ? { bookingId: input.bookingId } : {}), ...(input.context ?? {}) },
          dedupeKey: input.dedupeKey,
        })
        .onConflictDoNothing({ target: [run.organizationId, run.flowId, run.contactId, run.dedupeKey] })
        .returning({ id: run.id });
      if (createdRun.length === 0) return false;

      const inserted = await tx
        .insert(schema.automationQueue)
        .values({
          id: newId("automationQueue"),
          organizationId: input.organizationId,
          flowId: input.flowId,
          contactId: input.contactId,
          stepId: first,
          scheduledFor: input.scheduledFor,
          dedupeKey: input.dedupeKey,
          bookingId: input.bookingId ?? null,
          runId,
        })
        .onConflictDoNothing({
          target: [
            schema.automationQueue.organizationId,
            schema.automationQueue.flowId,
            schema.automationQueue.contactId,
            schema.automationQueue.dedupeKey,
          ],
        })
        .returning({ id: schema.automationQueue.id });
      if (inserted.length === 0) {
        await tx.delete(run).where(eq(run.id, runId));
        return false;
      }
      return true;
    });
  },

  /**
   * Cancela lo que quedaba de una cita: las EJECUCIONES (incluidas las de tareas ya tomadas) y las tareas
   * pendientes. Orden de candados: primero el `run`, luego la cola — el mismo con que avanza una ejecución —, así
   * una tarea en vuelo que termine después ve el `run` cancelado y no encola el paso siguiente.
   */
  async cancelPendingForBooking(organizationId, bookingId, reason, opts = {}) {
    const q = schema.automationQueue;
    const r = schema.automationRun;
    const f = schema.automationFlow;
    return getDb().transaction(async (tx) => {
      const exceptRuns = opts.exceptTrigger
        ? sql` and "q"."flow_id" not in (select "f"."id" from "automation_flow" as "f" where "f"."organization_id" = ${organizationId} and "f"."trigger_type" = ${opts.exceptTrigger})`
        : sql``;
      await tx
        .update(r)
        .set({ status: "cancelled", waitingFor: null, endedAt: new Date() })
        .where(
          scoped(
            r.organizationId,
            organizationId,
            inArray(r.status, ["running", "waiting"]),
            sql`"automation_run"."id" in (select "q"."run_id" from "automation_queue" as "q" where "q"."booking_id" = ${bookingId} and "q"."status" in ('pending', 'processing') and "q"."run_id" is not null${exceptRuns})`
          )
        );
      const rows = await tx
        .update(q)
        .set({ status: "cancelled", lockedAt: null, error: reason })
        .where(
          scoped(
            q.organizationId,
            organizationId,
            eq(q.bookingId, bookingId),
            eq(q.status, "pending"),
            opts.exceptTrigger
              ? sql`${q.flowId} not in (select ${f.id} from ${f} where ${f.organizationId} = ${organizationId} and ${f.triggerType} = ${opts.exceptTrigger})`
              : undefined
          )
        )
        .returning({ id: q.id });
      return rows.length;
    });
  },
};
