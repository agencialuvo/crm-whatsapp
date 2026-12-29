import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { renderVars } from "@/lib/automation";
import { chatlessReadiness, describeVariableGaps, OPEN_CHAT_KEY, openingSendProblem, type SendPlan } from "@/lib/automation-reach";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { evaluarAlcance, type ContactoAlcance } from "@/lib/segments/alcance";
import { SILENCIO_TRAS_NO_DIAS } from "@/lib/segments/botones";
import {
  contadoresVacios,
  debePausarPorFallos,
  filtroIncumplido,
  guardasDeFiltros,
  type GuardasEnvio,
  SIN_GUARDAS,
  exigeConsentimiento,
  loteVencido,
  MAX_INTENTOS_ENCOLAR,
  motivoOmisionTexto,
  reaccionAMeta,
  REACCION_META,
  resultadoDeEnvio,
  senalesVacias,
  textoPausaMeta,
  type SenalesMeta,
  siguienteEstado,
  siguienteLote,
  totalEscritos,
  VENTANA_CONVERSION_DIAS,
  crearCampanaSchema,
  type AccionCampana,
  type CampanaDto,
  type ContadoresCampana,
  type CrearCampanaInput,
  type DestinatarioDto,
  type DestinatariosPaginaDto,
  type EstadoDestinatario,
  type Proposito,
} from "@/lib/segments/campana";
import { MOTIVOS, type Filtros, type MotivoExclusion } from "@/lib/segments/filtros";
import { ignoredKeySet } from "@/server/ai/ignored";
import { AutomationError } from "@/server/automation/http";
import { dbTriggerStore } from "@/server/automation/trigger-store";
import { flowTemplateGaps } from "@/server/automation/variable-check";
import { notify } from "@/server/notifications/service";
import { esClienteSql, evaluarSegmento, llavesDeBaja, yaAgendoSql } from "@/server/segments/vista-previa";

/**
 * Segmentos (Paso 3) — campañas a un segmento de contactos existentes, con envío CONTROLADO.
 *
 * No hay un camino de envío aparte: cada contacto arranca una ejecución del flujo MANUAL elegido con `enqueueFirstStep`
 * (como el rescate de cumpleaños y la recompra), así que el MOTOR sigue aplicando, al enviar: baja, ventana de 24 h /
 * plantilla aprobada, tope de mensajes por contacto, saldo de monedas y solo chats reales (nada del Laboratorio).
 * Lo de este módulo es decidir QUIÉN entra, EN QUÉ ORDEN y A QUÉ RITMO, y poder frenarlo:
 *
 *  - **Crear** (borrador): se calcula la audiencia con las mismas reglas de la vista previa (más el permiso de WhatsApp si
 *    la campaña lo exige) y se PERSISTEN todos los destinatarios, también los excluidos con su motivo.
 *  - **Lanzar**: pasa a `en_curso` (o `programada`). Un barrido (`tickCampanas`, cada 30 s) reclama un lote con un UPDATE
 *    condicional sobre `next_batch_at` —una sola instancia por lote— y encola `batch_size` destinatarios cada
 *    `interval_seconds`.
 *  - **Reclamar → encolar → soltar si falla**: el destinatario pasa de `pendiente` a `encolado` ANTES de encolar (así dos
 *    barridos no le escriben dos veces); si encolar falla vuelve a `pendiente` (3 intentos, luego `fallido`). La llave de la
 *    ejecución (`segment_campaign:<id>`) hace idempotente el segundo seguro: nunca dos envíos al mismo contacto.
 *  - **Revalidar al enviar**: la audiencia se calculó al crear; entre tanto alguien pudo darse de baja o ignorarse. Cada
 *    lote vuelve a mirar (baja, ignorados, permiso, chat, ventana, otra campaña reciente) y omite con su motivo.
 *  - **Pausar / cancelar**: lo encolado que aún NO salió se retira de la cola (la ejecución se borra para poder
 *    reencolarlo al reanudar sin duplicar); lo que ya salió no se toca. Una tarea en vuelo termina y se concilia luego.
 *  - **Conciliar**: lo encolado se lee de la cola (enviado / omitido / fallido) y, hasta 30 días después, `enviado` pasa a
 *    `convertido` si la persona agendó o compró. Con muchos fallos la campaña se pausa sola y avisa en la campanita.
 */

/* ─── Dependencias (inyectables en las pruebas) ─── */

export type CampanaDeps = {
  now(): Date;
  /** El plan de envíos del flujo (qué envía y si abre con plantilla). */
  sendPlan(organizationId: string, flowId: string): Promise<SendPlan>;
  /** Encola la ejecución del flujo para el contacto; `false` si ya existía. Lanza si no se pudo. */
  enqueue(input: {
    organizationId: string;
    flowId: string;
    contactId: string;
    campaignId: string;
    proposito: Proposito;
    openChat: boolean;
    servicio: { serviceName?: string; comboName?: string };
    scheduledFor: Date;
  }): Promise<boolean>;
  notify: typeof notify;
};

export const campanaDedupeKey = (campaignId: string) => `segment_campaign:${campaignId}`;

export const dbCampanaDeps: CampanaDeps = {
  now: () => new Date(),
  sendPlan: (org, flowId) => dbTriggerStore.sendPlan!(org, flowId),
  enqueue: (i) =>
    dbTriggerStore.enqueueFirstStep({
      organizationId: i.organizationId,
      flowId: i.flowId,
      contactId: i.contactId,
      scheduledFor: i.scheduledFor,
      dedupeKey: campanaDedupeKey(i.campaignId),
      context: {
        source: "segment_campaign",
        campaignId: i.campaignId,
        purpose: i.proposito,
        ...i.servicio,
        ...(i.openChat ? { [OPEN_CHAT_KEY]: true } : {}),
      },
    }),
  notify,
};

const camp = schema.segmentCampaign;
const rec = schema.segmentCampaignRecipient;
const CHUNK = 500;
/** Columnas del destinatario escritas completas: dentro de una subconsulta Drizzle las dejaría sin calificar y chocarían con las de la subconsulta. */
const R_CONTACTO = sql.raw('"segment_campaign_recipient"."contact_id"');
const R_RESUELTO = sql.raw('"segment_campaign_recipient"."resolved_at"');

type CampRow = typeof camp.$inferSelect;

/* ─── Validar el flujo ─── */

type FlujoRow = { id: string; name: string; triggerType: string; active: boolean };

async function cargarFlujo(org: string, flowId: string): Promise<FlujoRow | null> {
  const f = schema.automationFlow;
  const [row] = await getDb()
    .select({ id: f.id, name: f.name, triggerType: f.triggerType, active: f.active })
    .from(f)
    .where(scoped(f.organizationId, org, eq(f.id, flowId)))
    .limit(1);
  return row ?? null;
}

/** El nombre del servicio u oferta del filtro «Le interesó», para `{{servicio}}` en el mensaje. */
async function servicioDeInteres(org: string, filtros: Filtros): Promise<{ serviceName?: string; comboName?: string }> {
  const id = filtros.servicioInteresId;
  if (!id) return {};
  const sv = schema.service;
  const cb = schema.combo;
  const [s] = await getDb().select({ n: sv.name }).from(sv).where(scoped(sv.organizationId, org, eq(sv.id, id))).limit(1);
  if (s) return { serviceName: s.n };
  const [c] = await getDb().select({ n: cb.name }).from(cb).where(scoped(cb.organizationId, org, eq(cb.id, id))).limit(1);
  return c ? { comboName: c.n } : {};
}

/**
 * Lo que el flujo debe cumplir para servir a esta campaña. Lanza `AutomationError` con el motivo en palabras del negocio.
 * Devuelve el plan para no leerlo dos veces.
 */
async function validarFlujo(
  org: string,
  flujo: FlujoRow | null,
  input: { filtros: Filtros; proposito: Proposito },
  deps: CampanaDeps
): Promise<SendPlan> {
  if (!flujo) throw new AutomationError("not_found", 404, "El flujo no existe");
  if (flujo.triggerType !== "manual") {
    throw new AutomationError("not_manual_flow", 422, "La campaña se envía con un flujo de disparador «Manual»");
  }
  if (!flujo.active) throw new AutomationError("flow_inactive", 409, "Enciende el flujo para poder enviar la campaña");
  const plan = await deps.sendPlan(org, flujo.id);
  if (input.filtros.modo === "plantilla") {
    const problema = openingSendProblem(plan);
    if (problema) throw new AutomationError("template_required", 422, problema);
  } else if (plan.sends.length === 0) {
    throw new AutomationError("template_required", 422, "El flujo no envía ningún mensaje");
  }
  // Ninguna plantilla puede salir con un valor vacío (Meta la rechaza entera): se avisa ANTES de empezar.
  const interes = await servicioDeInteres(org, input.filtros);
  const hoy = deps.now().toISOString().slice(0, 10);
  const huecos = await flowTemplateGaps(org, flujo.id, (raw) =>
    renderVars(raw, { name: "Cliente", servicio: interes.serviceName ?? interes.comboName ?? null, dates: { today: hoy } })
  );
  if (huecos.length > 0) {
    throw new AutomationError(
      "missing_variable",
      422,
      `${huecos.map((g) => describeVariableGaps(g.templateName, g.gaps)).join(" ")} Completa esa variable en el paso del flujo (o elige el filtro «Le interesó» si usa {{servicio}}).`
    );
  }
  // Un seguimiento no puede salir con una plantilla de Marketing: Meta la trata (y la cobra) como promoción.
  if (input.proposito === "seguimiento") {
    const ids = plan.sends.map((s) => s.templateId).filter((x): x is string => !!x);
    if (ids.length > 0) {
      const t = schema.template;
      const filas = await getDb().select({ category: t.category }).from(t).where(scoped(t.organizationId, org, inArray(t.id, ids)));
      if (filas.some((f) => f.category.toUpperCase() === "MARKETING")) {
        throw new AutomationError(
          "marketing_template",
          422,
          "El flujo usa una plantilla de Marketing. Para ofertas abiertas marca la campaña como «Promoción» (exige que la persona haya aceptado recibir mensajes); para un seguimiento usa una plantilla de Utilidad."
        );
      }
    }
  }
  return plan;
}

/* ─── Crear (borrador con la audiencia persistida) ─── */

export async function crearCampana(
  org: string,
  userId: string | null,
  raw: CrearCampanaInput,
  deps: CampanaDeps = dbCampanaDeps
): Promise<CampanaDto> {
  const input = crearCampanaSchema.parse(raw);
  const flujo = await cargarFlujo(org, input.flujoId);
  const plan = await validarFlujo(org, flujo, input, deps);
  const exige = exigeConsentimiento(input.proposito, input.exigirConsentimiento);
  const programada = input.programadaPara ? new Date(input.programadaPara) : null;
  if (programada && programada.getTime() <= deps.now().getTime()) {
    throw new AutomationError("schedule_in_past", 422, "La fecha de inicio ya pasó");
  }

  const { filas, alcance, truncado } = await evaluarSegmento(org, input.filtros, exige);
  const listos = filas.filter((f) => alcance.get(f.id)?.listo);
  if (listos.length === 0) {
    throw new AutomationError("empty_audience", 422, "Con estos filtros no hay a quién escribirle. Revisa la vista previa.");
  }
  const flowOpensChat = chatlessReadiness(plan).ok;

  const porMotivo = Object.fromEntries(MOTIVOS.map((m) => [m, 0])) as Record<MotivoExclusion, number>;
  const filasDest: (typeof rec.$inferInsert)[] = [];
  const campaignId = newId("segmentCampaign");
  let pos = 0;
  let aceptados = 0;
  for (const f of filas) {
    const a = alcance.get(f.id)!;
    const base = { id: newId("segmentCampaignRecipient"), organizationId: org, campaignId, contactId: f.id, position: pos++ };
    if (!a.listo) {
      porMotivo[a.motivo]++;
      filasDest.push({ ...base, status: "omitido", reason: a.motivo, resolvedAt: deps.now() });
    } else if (aceptados >= input.maxDestinatarios) {
      filasDest.push({ ...base, status: "omitido", reason: "over_limit", via: a.via, resolvedAt: deps.now() });
    } else if (a.via === "abre_chat" && !flowOpensChat) {
      // Sin chat solo se le abre con plantillas aprobadas, y este flujo envía algo más: se dice desde ahora.
      filasDest.push({ ...base, status: "omitido", reason: "needs_template", via: a.via, resolvedAt: deps.now() });
    } else {
      aceptados++;
      filasDest.push({ ...base, status: "pendiente", via: a.via });
    }
  }

  await getDb().transaction(async (tx) => {
    await tx.insert(camp).values({
      id: campaignId,
      organizationId: org,
      name: input.nombre,
      status: "borrador",
      purpose: input.proposito,
      requireConsent: exige,
      flowId: input.flujoId,
      filters: input.filtros,
      audience: {
        coinciden: filas.length,
        listos: listos.length,
        excluidos: filas.length - listos.length,
        porMotivo,
        truncado,
      },
      batchSize: input.loteTamano,
      intervalSeconds: input.intervaloSegundos,
      maxRecipients: input.maxDestinatarios,
      cooldownDays: input.enfriamientoDias,
      scheduledFor: programada,
      createdBy: userId,
    });
    for (let i = 0; i < filasDest.length; i += CHUNK) await tx.insert(rec).values(filasDest.slice(i, i + CHUNK));
  });
  return (await obtenerCampana(org, campaignId))!;
}

/* ─── Lecturas ─── */

async function contadoresDe(org: string, ids: readonly string[]): Promise<Map<string, ContadoresCampana>> {
  const out = new Map<string, ContadoresCampana>();
  if (ids.length === 0) return out;
  const filas = await getDb()
    .select({ campaignId: rec.campaignId, status: rec.status, n: sql<number>`count(*)::int` })
    .from(rec)
    .where(scoped(rec.organizationId, org, inArray(rec.campaignId, [...ids])))
    .groupBy(rec.campaignId, rec.status);
  for (const f of filas) {
    const c = out.get(f.campaignId) ?? contadoresVacios();
    c[f.status as EstadoDestinatario] = f.n;
    c.total += f.n;
    out.set(f.campaignId, c);
  }
  return out;
}

function aDto(c: CampRow, flujoNombre: string | null, contadores: ContadoresCampana): CampanaDto {
  const audiencia = c.audience as CampanaDto["audiencia"];
  return {
    id: c.id,
    nombre: c.name,
    estado: c.status,
    proposito: c.purpose,
    exigeConsentimiento: c.requireConsent,
    flujoId: c.flowId,
    flujoNombre,
    filtros: c.filters as CampanaDto["filtros"],
    audiencia,
    maxDestinatarios: c.maxRecipients,
    loteTamano: c.batchSize,
    intervaloSegundos: c.intervalSeconds,
    enfriamientoDias: c.cooldownDays,
    programadaPara: c.scheduledFor?.toISOString() ?? null,
    proximoLoteEn: c.nextBatchAt?.toISOString() ?? null,
    lanzadaEn: c.launchedAt?.toISOString() ?? null,
    pausadaEn: c.pausedAt?.toISOString() ?? null,
    motivoPausa: c.pauseReason,
    terminadaEn: c.finishedAt?.toISOString() ?? null,
    creadaEn: c.createdAt.toISOString(),
    contadores,
  };
}

export async function listarCampanas(org: string): Promise<CampanaDto[]> {
  const f = schema.automationFlow;
  const filas = await getDb()
    .select({ c: camp, flujo: f.name })
    .from(camp)
    .leftJoin(f, and(eq(f.id, camp.flowId), eq(f.organizationId, camp.organizationId)))
    .where(scoped(camp.organizationId, org))
    .orderBy(desc(camp.createdAt), desc(camp.id))
    .limit(100);
  const cont = await contadoresDe(org, filas.map((x) => x.c.id));
  return filas.map((x) => aDto(x.c, x.flujo, cont.get(x.c.id) ?? contadoresVacios()));
}

export async function obtenerCampana(org: string, id: string): Promise<CampanaDto | null> {
  const f = schema.automationFlow;
  const [fila] = await getDb()
    .select({ c: camp, flujo: f.name })
    .from(camp)
    .leftJoin(f, and(eq(f.id, camp.flowId), eq(f.organizationId, camp.organizationId)))
    .where(scoped(camp.organizationId, org, eq(camp.id, id)))
    .limit(1);
  if (!fila) return null;
  return aDto(fila.c, fila.flujo, (await contadoresDe(org, [id])).get(id) ?? contadoresVacios());
}

export async function listarDestinatarios(
  org: string,
  campaignId: string,
  q: { estado: EstadoDestinatario | "todos"; pagina: number; porPagina: number }
): Promise<DestinatariosPaginaDto> {
  const c = schema.contact;
  const donde = scoped(rec.organizationId, org, eq(rec.campaignId, campaignId), q.estado === "todos" ? undefined : eq(rec.status, q.estado));
  const [total] = await getDb().select({ n: sql<number>`count(*)::int` }).from(rec).where(donde);
  const filas = await getDb()
    .select({
      contactId: rec.contactId,
      nombre: c.name,
      telefono: c.phone,
      estado: rec.status,
      motivo: rec.reason,
      detalle: rec.detail,
      via: rec.via,
      resolvedAt: rec.resolvedAt,
    })
    .from(rec)
    .innerJoin(c, and(eq(c.id, rec.contactId), eq(c.organizationId, rec.organizationId)))
    .where(donde)
    .orderBy(asc(rec.position), asc(rec.id))
    .limit(q.porPagina)
    .offset((q.pagina - 1) * q.porPagina);
  const items: DestinatarioDto[] = filas.map((f) => ({
    contactId: f.contactId,
    nombre: f.nombre,
    telefono: f.telefono,
    estado: f.estado,
    motivo: f.motivo ? motivoOmisionTexto(f.motivo) : null,
    via: f.via,
    enviadoEn: f.estado === "enviado" || f.estado === "convertido" ? (f.resolvedAt?.toISOString() ?? null) : null,
  }));
  return { items, total: total?.n ?? 0, pagina: q.pagina, porPagina: q.porPagina };
}

/** Los flujos manuales encendidos con que se puede enviar una campaña. */
export async function flujosParaCampana(org: string): Promise<{ id: string; nombre: string }[]> {
  const f = schema.automationFlow;
  const filas = await getDb()
    .select({ id: f.id, nombre: f.name })
    .from(f)
    .where(scoped(f.organizationId, org, eq(f.triggerType, "manual"), eq(f.active, true)))
    .orderBy(asc(f.name));
  return filas;
}

/* ─── Acciones: lanzar, pausar, reanudar, cancelar ─── */

async function cargarCampana(org: string, id: string): Promise<CampRow> {
  const [row] = await getDb().select().from(camp).where(scoped(camp.organizationId, org, eq(camp.id, id))).limit(1);
  if (!row) throw new AutomationError("not_found", 404, "La campaña no existe");
  return row;
}

/**
 * Retira de la cola lo que se encoló y todavía NO salió (tarea `pending`). Borra su ejecución para que, al reanudar, el
 * destinatario pueda reencolarse con la misma llave sin duplicar. Una tarea en vuelo (`processing`) o ya enviada no se toca.
 * Devuelve los contactos liberados.
 */
async function retirarEncolados(org: string, campaignId: string, motivo: string): Promise<string[]> {
  const q = schema.automationQueue;
  const r = schema.automationRun;
  const key = campanaDedupeKey(campaignId);
  return getDb().transaction(async (tx) => {
    // Mismo orden de candados que el motor: primero la ejecución, luego la tarea.
    const pendientes = await tx
      .select({ id: q.id, runId: q.runId, contactId: q.contactId })
      .from(q)
      .where(scoped(q.organizationId, org, eq(q.dedupeKey, key), eq(q.status, "pending")));
    if (pendientes.length === 0) return [];
    const runIds = pendientes.map((p) => p.runId).filter((x): x is string => !!x);
    if (runIds.length > 0) {
      await tx
        .update(r)
        .set({ status: "cancelled", waitingFor: null, endedAt: new Date() })
        .where(scoped(r.organizationId, org, inArray(r.id, runIds), inArray(r.status, ["running", "waiting"])));
    }
    await tx
      .update(q)
      .set({ status: "cancelled", lockedAt: null, error: motivo })
      .where(scoped(q.organizationId, org, inArray(q.id, pendientes.map((p) => p.id)), eq(q.status, "pending")));
    // La ejecución cancelada ya no sirve y estorbaría a la llave: se borra (la cola se va en cascada).
    if (runIds.length > 0) await tx.delete(r).where(scoped(r.organizationId, org, inArray(r.id, runIds), eq(r.status, "cancelled")));
    return pendientes.map((p) => p.contactId);
  });
}

export async function accionDeCampana(
  org: string,
  id: string,
  accion: AccionCampana,
  deps: CampanaDeps = dbCampanaDeps,
  opts: { automatica?: string } = {}
): Promise<CampanaDto> {
  const c = await cargarCampana(org, id);
  const ahora = deps.now();
  const programada = !!c.scheduledFor && c.scheduledFor.getTime() > ahora.getTime();
  const destino = siguienteEstado(c.status, accion, { programada });
  if (!destino) {
    throw new AutomationError("invalid_transition", 409, `Una campaña «${c.status}» no se puede ${accion}`);
  }

  if (accion === "lanzar" || accion === "reanudar") {
    // Antes de arrancar se vuelve a mirar el flujo: pudo apagarse o cambiar desde que se creó la campaña.
    const flujo = c.flowId ? await cargarFlujo(org, c.flowId) : null;
    await validarFlujo(org, flujo, { filtros: c.filters as Filtros, proposito: c.purpose }, deps);
    await getDb()
      .update(camp)
      .set({
        status: destino,
        launchedAt: c.launchedAt ?? ahora,
        pausedAt: null,
        pauseReason: null,
        nextBatchAt: programada && accion === "lanzar" ? c.scheduledFor : ahora,
        updatedAt: ahora,
      })
      .where(scoped(camp.organizationId, org, eq(camp.id, id), eq(camp.status, c.status)));
    if (destino === "en_curso") await avanzarCampana(org, id, deps).catch((e) => console.error("[campañas] primer lote:", e));
  } else if (accion === "pausar") {
    const cambio = await getDb()
      .update(camp)
      .set({ status: "pausada", pausedAt: ahora, pauseReason: opts.automatica ?? null, updatedAt: ahora })
      .where(scoped(camp.organizationId, org, eq(camp.id, id), eq(camp.status, c.status)))
      .returning({ id: camp.id });
    if (cambio.length === 0) throw new AutomationError("invalid_transition", 409, "La campaña ya cambió de estado");
    // Lo encolado que no salió vuelve a «por enviar»: al reanudar se reencola sin duplicar.
    const liberados = await retirarEncolados(org, id, "campaign_paused");
    await liberarDestinatarios(org, id, liberados, "pendiente");
  } else {
    const cambio = await getDb()
      .update(camp)
      .set({ status: "cancelada", finishedAt: ahora, nextBatchAt: null, updatedAt: ahora })
      .where(scoped(camp.organizationId, org, eq(camp.id, id), eq(camp.status, c.status)))
      .returning({ id: camp.id });
    if (cambio.length === 0) throw new AutomationError("invalid_transition", 409, "La campaña ya cambió de estado");
    await retirarEncolados(org, id, "campaign_cancelled");
    // Nadie más recibe nada: lo que estaba por enviar o en cola sin salir queda omitido por la cancelación.
    await getDb()
      .update(rec)
      .set({ status: "omitido", reason: "campaign_cancelled", resolvedAt: ahora })
      .where(scoped(rec.organizationId, org, eq(rec.campaignId, id), inArray(rec.status, ["pendiente", "encolado"]), sql`not exists (select 1 from automation_queue q where q.organization_id = ${org} and q.contact_id = ${R_CONTACTO} and q.dedupe_key = ${campanaDedupeKey(id)} and q.status in ('processing','completed'))`));
  }
  return (await obtenerCampana(org, id))!;
}

async function liberarDestinatarios(org: string, campaignId: string, contactIds: readonly string[], a: "pendiente"): Promise<void> {
  if (contactIds.length === 0) return;
  for (let i = 0; i < contactIds.length; i += CHUNK) {
    await getDb()
      .update(rec)
      .set({ status: a, queuedAt: null })
      .where(scoped(rec.organizationId, org, eq(rec.campaignId, campaignId), eq(rec.status, "encolado"), inArray(rec.contactId, contactIds.slice(i, i + CHUNK))));
  }
}

/* ─── Conciliar: qué pasó con lo encolado, y quién agendó o compró ─── */

export async function conciliarCampana(org: string, id: string, ahora: Date = new Date()): Promise<{ resueltos: number; convertidos: number }> {
  const db = getDb();
  const q = schema.automationQueue;
  const key = campanaDedupeKey(id);
  let resueltos = 0;

  const encolados = await db
    .select({ id: rec.id, contactId: rec.contactId, queuedAt: rec.queuedAt })
    .from(rec)
    .where(scoped(rec.organizationId, org, eq(rec.campaignId, id), eq(rec.status, "encolado")))
    .limit(2000);
  if (encolados.length > 0) {
    const tareas = await db
      .select({ contactId: q.contactId, status: q.status, error: q.error })
      .from(q)
      .where(scoped(q.organizationId, org, eq(q.dedupeKey, key), inArray(q.contactId, encolados.map((e) => e.contactId))));
    const porContacto = new Map(tareas.map((t) => [t.contactId, t]));
    const grupos = new Map<string, { estado: "enviado" | "omitido" | "fallido"; motivo: string | null; detalle: string | null; ids: string[] }>();
    for (const e of encolados) {
      const t = porContacto.get(e.contactId);
      // Sin tarea (se borró el flujo y con él su cola): pasados unos minutos se da por cancelado en vez de quedar «en cola» para siempre.
      const r = t
        ? resultadoDeEnvio({ status: t.status, error: t.error })
        : e.queuedAt && ahora.getTime() - e.queuedAt.getTime() > 2 * 60_000
          ? { estado: "omitido" as const, motivo: "flow_inactive", detalle: null }
          : null;
      if (!r) continue;
      const k = `${r.estado}|${r.motivo ?? ""}|${r.detalle ?? ""}`;
      const g = grupos.get(k) ?? { ...r, ids: [] };
      g.ids.push(e.id);
      grupos.set(k, g);
    }
    for (const g of grupos.values()) {
      for (let i = 0; i < g.ids.length; i += CHUNK) {
        const r = await db
          .update(rec)
          .set({ status: g.estado, reason: g.motivo, detail: g.detalle, resolvedAt: ahora })
          .where(scoped(rec.organizationId, org, eq(rec.campaignId, id), eq(rec.status, "encolado"), inArray(rec.id, g.ids.slice(i, i + CHUNK))))
          .returning({ id: rec.id });
        resueltos += r.length;
      }
    }
  }

  // «Funcionó»: agendó o compró DESPUÉS de que se le escribió (hasta 30 días).
  const desde = new Date(ahora.getTime() - VENTANA_CONVERSION_DIAS * 86_400_000);
  const conv = await db
    .update(rec)
    .set({ status: "convertido", convertedAt: ahora })
    .where(
      scoped(
        rec.organizationId,
        org,
        eq(rec.campaignId, id),
        eq(rec.status, "enviado"),
        gt(rec.resolvedAt, desde),
        sql`(
          exists (select 1 from booking b where b.organization_id = ${org} and b.contact_id = ${R_CONTACTO} and b.kind = 'session' and b.is_test = false
            and b.status in ('agendada','realizada','pendiente_pago') and b.created_at > ${R_RESUELTO})
          or exists (select 1 from service_sale s where s.organization_id = ${org} and s.contact_id = ${R_CONTACTO} and s.created_at > ${R_RESUELTO})
        )`
      )
    )
    .returning({ id: rec.id });
  return { resueltos, convertidos: conv.length };
}

/* ─── Lo que Meta dijo (Paso 4) ─── */

/**
 * Cuenta, por código, lo que Meta respondió a ESTA campaña en la última hora. Dos fuentes:
 *  - el rechazo inmediato: la tarea de la cola lleva «(Meta NNN)» en su error (vivas o falladas; una completada ya salió);
 *  - el rechazo posterior (webhook de estados): el mensaje de automatización quedó `failed` con el mismo texto, y es de
 *    la campaña si es de un destinatario suyo y salió después de encolarlo.
 * Todo acotado por organización y por los destinatarios de la campaña.
 */
export async function leerSenalesMeta(org: string, campaignId: string, ahora: Date): Promise<SenalesMeta> {
  const desde = new Date(ahora.getTime() - REACCION_META.ventanaMin * 60_000).toISOString();
  const reciente = new Date(ahora.getTime() - REACCION_META.frenoMin * 60_000).toISOString();
  const key = campanaDedupeKey(campaignId);
  const filas = (await getDb().execute(sql`
    select s.code as code, count(*)::int as n, count(*) filter (where s.at > ${reciente}::timestamp)::int as reciente
    from (
      select substring(q.error from '\\(Meta ([0-9]{6})\\)') as code, r.queued_at as at
      from automation_queue q
      join segment_campaign_recipient r on r.organization_id = q.organization_id and r.contact_id = q.contact_id and r.campaign_id = ${campaignId}
      where q.organization_id = ${org} and q.dedupe_key = ${key} and q.status in ('pending','processing','failed')
        and q.error like '%(Meta 13%' and r.queued_at > ${desde}::timestamp
      union all
      select substring(m.error from '\\(Meta ([0-9]{6})\\)') as code, m.created_at as at
      from message m
      join conversation cv on cv.id = m.conversation_id and cv.organization_id = m.organization_id
      join segment_campaign_recipient r on r.organization_id = m.organization_id and r.contact_id = cv.contact_id and r.campaign_id = ${campaignId}
      where m.organization_id = ${org} and m.direction = 'out' and m.origin = 'automation' and m.status = 'failed'
        and m.error like '%(Meta 13%' and r.queued_at is not null and m.created_at >= r.queued_at and m.created_at > ${desde}::timestamp
    ) s
    where s.code in ('131049','131048','130429')
    group by s.code
  `)) as unknown as { code: string; n: number; reciente: number }[];
  const out = senalesVacias();
  for (const f of filas) {
    if (f.code === "131049") out.c131049 = Number(f.n);
    else if (f.code === "131048") out.c131048 = Number(f.n);
    else if (f.code === "130429") {
      out.c130429 = Number(f.n);
      out.rafagaReciente = Number(f.reciente);
    }
  }
  return out;
}

/* ─── Avanzar: un lote ─── */

type Hechos = {
  contactId: string;
  channel: "whatsapp";
  waIdentity: string;
  phone: string | null;
  waUserId: string | null;
  createdAt: Date;
  optedOutAt: Date | null;
  consentAt: Date | null;
  convId: string | null;
  ultimoEntrante: Date | null;
  tienePrueba: boolean;
  campanaReciente: boolean;
  /** Tiene una cita agendada, realizada, no-show o pendiente de pago (las canceladas no cuentan). */
  yaAgendo?: boolean;
  /** Pagó en Caja o tiene una cita realizada. */
  esCliente?: boolean;
  /** Tocó «No por ahora» en una campaña de los últimos días: no se le insiste en este ciclo. */
  dijoNoReciente?: boolean;
};

async function leerHechos(
  org: string,
  campaignId: string,
  contactIds: readonly string[],
  ahora: Date,
  enfriamientoDias: number
): Promise<Map<string, Hechos>> {
  const c = schema.contact;
  const cv = schema.conversation;
  const desde = new Date(ahora.getTime() - enfriamientoDias * 86_400_000);
  const silencio = new Date(ahora.getTime() - SILENCIO_TRAS_NO_DIAS * 86_400_000);
  const filas = await getDb()
    .select({
      contactId: c.id,
      channel: c.channel,
      waIdentity: c.waIdentity,
      phone: c.phone,
      waUserId: c.waUserId,
      createdAt: c.createdAt,
      optedOutAt: c.optedOutAt,
      consentAt: c.whatsappConsentAt,
      convId: cv.id,
      ultimoEntrante: cv.lastInboundAt,
      tienePrueba: sql<boolean>`exists (select 1 from conversation ct where ct.organization_id = ${org} and ct.contact_id = "contact"."id" and ct.is_test = true)`,
      // Otra campaña le escribió (o lo tiene en cola) hace poco: no se le escribe dos veces en el mismo hilo de ofertas.
      // Con 0 días no hay enfriamiento: nunca coincide.
      campanaReciente: sql<boolean>`${enfriamientoDias > 0 ? sql`true` : sql`false`} and exists (select 1 from segment_campaign_recipient r2 where r2.organization_id = ${org} and r2.contact_id = "contact"."id" and r2.campaign_id <> ${campaignId} and r2.status in ('enviado','convertido','encolado') and coalesce(r2.resolved_at, r2.queued_at) > ${desde.toISOString()}::timestamp)`,
      // Lo que pudo pasar entre que se creó la campaña y sale este lote: agendó o pagó.
      dijoNoReciente: sql<boolean>`exists (select 1 from segment_campaign_recipient r3 where r3.organization_id = ${org} and r3.contact_id = "contact"."id" and r3.response = 'no' and r3.responded_at > ${silencio.toISOString()}::timestamp)`,
      yaAgendo: sql<boolean>`${yaAgendoSql(org)}`,
      esCliente: sql<boolean>`${esClienteSql(org)}`,
    })
    .from(c)
    .leftJoin(cv, and(eq(cv.contactId, c.id), eq(cv.organizationId, c.organizationId), eq(cv.isTest, false)))
    .where(scoped(c.organizationId, org, inArray(c.id, [...contactIds])));
  return new Map(
    filas.map((f) => [
      f.contactId,
      { ...f, channel: f.channel as "whatsapp", campanaReciente: !!f.campanaReciente, tienePrueba: !!f.tienePrueba, yaAgendo: !!f.yaAgendo, esCliente: !!f.esCliente, dijoNoReciente: !!f.dijoNoReciente },
    ])
  );
}

/**
 * ¿Se le puede escribir AHORA? Vuelve a mirar lo que pudo cambiar desde que se creó la campaña. Pura sobre lo leído.
 */
export function decidirEnvio(
  h: Hechos | undefined,
  ctx: {
    ignoradas: ReadonlySet<string>;
    bajas: ReadonlySet<string>;
    ahora: Date;
    modo: Filtros["modo"];
    exigirConsentimiento: boolean;
    flujoAbreChat: boolean;
    /** Los filtros de la campaña que se vuelven a mirar (agendó, pagó, escribió de nuevo). Sin ellos, solo el alcance. */
    guardas?: GuardasEnvio;
  }
): { ok: true; via: string } | { ok: false; motivo: string } {
  if (!h || h.channel !== "whatsapp") return { ok: false, motivo: "no_longer_reachable" };
  const contacto: ContactoAlcance = {
    id: h.contactId,
    channel: h.channel,
    waIdentity: h.waIdentity,
    phone: h.phone,
    waUserId: h.waUserId,
    createdAt: h.createdAt,
    optedOut: h.optedOutAt !== null,
    tieneChatReal: h.convId !== null,
    tienePrueba: h.tienePrueba,
    ultimoEntrante: h.ultimoEntrante,
    consintio: h.consentAt !== null,
  };
  const a = evaluarAlcance([contacto], {
    ignoradas: ctx.ignoradas,
    bajas: ctx.bajas,
    ahora: ctx.ahora,
    modo: ctx.modo,
    exigirConsentimiento: ctx.exigirConsentimiento,
  }).get(h.contactId);
  if (!a || !a.listo) return { ok: false, motivo: a && !a.listo ? a.motivo : "no_longer_reachable" };
  // El segmento en caliente: la foto de la audiencia pudo envejecer (agendó, pagó o volvió a escribir).
  const incumplido = filtroIncumplido(h, ctx.guardas ?? SIN_GUARDAS, ctx.ahora);
  if (incumplido) return { ok: false, motivo: incumplido };
  if (h.dijoNoReciente) return { ok: false, motivo: "declined_recently" };
  if (h.campanaReciente) return { ok: false, motivo: "recent_campaign" };
  if (a.via === "abre_chat" && !ctx.flujoAbreChat) return { ok: false, motivo: "needs_template" };
  return { ok: true, via: a.via };
}

/**
 * Avanza UN lote de la campaña si le toca. Idempotente y seguro entre instancias: el lote se reclama con un UPDATE
 * condicional sobre `next_batch_at`. Devuelve cuántos se encolaron. Nunca deja un destinatario en un estado intermedio.
 */
export async function avanzarCampana(org: string, id: string, deps: CampanaDeps = dbCampanaDeps): Promise<{ encolados: number; omitidos: number }> {
  const ahora = deps.now();
  const c0 = await cargarCampana(org, id);
  if (c0.status !== "en_curso" || !loteVencido(c0.nextBatchAt, ahora)) return { encolados: 0, omitidos: 0 };

  // Reclamar el lote: solo una instancia gana; las demás ven `next_batch_at` en el futuro.
  const [c] = await getDb()
    .update(camp)
    .set({ nextBatchAt: siguienteLote(ahora, c0.intervalSeconds), updatedAt: ahora })
    .where(
      scoped(camp.organizationId, org, eq(camp.id, id), eq(camp.status, "en_curso"), or(isNull(camp.nextBatchAt), lte(camp.nextBatchAt, ahora)))
    )
    .returning();
  if (!c) return { encolados: 0, omitidos: 0 };

  await conciliarCampana(org, id, ahora);

  const pausar = async (motivo: string, aviso: string) => {
    await accionDeCampana(org, id, "pausar", deps, { automatica: motivo }).catch((e) => console.error("[campañas] no se pudo pausar sola:", e));
    await deps.notify(org, { title: "Campaña pausada", message: aviso, category: "whatsapp", link: "/automatizaciones/segmentos/campanas" });
  };

  // Paso 4: lo que Meta dijo manda sobre la autopausa genérica (es más específico y accionable).
  const reaccion = reaccionAMeta(await leerSenalesMeta(org, id, ahora), c.intervalSeconds);
  if (reaccion.accion === "pausar") {
    console.warn(`[campañas] ${id} pausada por Meta ${reaccion.codigo}`);
    await pausar(`meta_${reaccion.codigo}`, textoPausaMeta(c.name, reaccion.codigo));
    return { encolados: 0, omitidos: 0 };
  }
  if (reaccion.accion === "frenar") {
    // Sin pausar: el próximo lote espera más (nunca menos que el ritmo elegido); lo ya encolado se reintenta solo con espera.
    const hasta = new Date(ahora.getTime() + reaccion.minutos * 60_000);
    await getDb()
      .update(camp)
      .set({ nextBatchAt: hasta, updatedAt: ahora })
      .where(scoped(camp.organizationId, org, eq(camp.id, id), eq(camp.status, "en_curso")));
    console.warn(`[campañas] ${id} frenada ${reaccion.minutos} min por Meta ${reaccion.codigo}`);
    await deps.notify(org, {
      title: "Campaña más lenta",
      message: `Meta pidió ir más despacio (130429) en «${c.name}»: el próximo lote saldrá en ${reaccion.minutos} min. No hace falta que hagas nada.`,
      category: "whatsapp",
      link: "/automatizaciones/segmentos/campanas",
    });
    return { encolados: 0, omitidos: 0 };
  }

  const cont = (await contadoresDe(org, [id])).get(id) ?? contadoresVacios();
  if (debePausarPorFallos({ enviados: totalEscritos(cont), fallidos: cont.fallido })) {
    await pausar("many_failures", `La campaña «${c.name}» se pausó sola: ${cont.fallido} de los últimos envíos fallaron. Revisa los fallos y reanúdala cuando esté resuelto.`);
    return { encolados: 0, omitidos: 0 };
  }
  const flujo = c.flowId ? await cargarFlujo(org, c.flowId) : null;
  if (!flujo || !flujo.active || flujo.triggerType !== "manual") {
    await pausar("flow_inactive", `La campaña «${c.name}» se pausó: el flujo con que se envía está apagado o ya no existe.`);
    return { encolados: 0, omitidos: 0 };
  }

  const filtros = c.filters as Filtros;
  const guardas = guardasDeFiltros(filtros);
  const plan = await deps.sendPlan(org, flujo.id);
  const flujoAbreChat = chatlessReadiness(plan).ok;
  const lote = await getDb()
    .select({ id: rec.id, contactId: rec.contactId, attempts: rec.attempts })
    .from(rec)
    .where(scoped(rec.organizationId, org, eq(rec.campaignId, id), eq(rec.status, "pendiente")))
    .orderBy(asc(rec.position), asc(rec.id))
    .limit(c.batchSize);

  let encolados = 0;
  let omitidos = 0;
  if (lote.length > 0) {
    const [hechos, ignoradas, bajas, servicio] = await Promise.all([
      leerHechos(org, id, lote.map((l) => l.contactId), ahora, c.cooldownDays),
      ignoredKeySet(org, "whatsapp"),
      llavesDeBaja(org),
      servicioDeInteres(org, filtros),
    ]);
    for (const d of lote) {
      const h = hechos.get(d.contactId);
      const decision = decidirEnvio(h, { ignoradas, bajas, ahora, modo: filtros.modo, exigirConsentimiento: c.requireConsent, flujoAbreChat, guardas });
      if (!decision.ok) {
        const r = await getDb()
          .update(rec)
          .set({ status: "omitido", reason: decision.motivo, resolvedAt: ahora })
          .where(scoped(rec.organizationId, org, eq(rec.id, d.id), eq(rec.status, "pendiente")))
          .returning({ id: rec.id });
        omitidos += r.length;
        continue;
      }
      // 1) Reclamar ANTES de encolar: dos barridos no le escriben dos veces.
      const reclamado = await getDb()
        .update(rec)
        .set({ status: "encolado", queuedAt: ahora, attempts: sql`${rec.attempts} + 1` })
        .where(scoped(rec.organizationId, org, eq(rec.id, d.id), eq(rec.status, "pendiente")))
        .returning({ id: rec.id });
      if (reclamado.length === 0) continue;
      try {
        // 2) Encolar. `false` = ya existía la ejecución (la llave la hace idempotente): se queda encolado y se concilia.
        await deps.enqueue({
          organizationId: org,
          flowId: flujo.id,
          contactId: d.contactId,
          campaignId: id,
          proposito: c.purpose,
          openChat: decision.via === "abre_chat",
          servicio,
          scheduledFor: ahora,
        });
        encolados++;
      } catch (err) {
        console.error(`[campañas] no se pudo encolar a ${d.contactId} (campaña ${id}):`, err);
        // 3) Soltar si falla: vuelve a «por enviar»; tras 3 intentos queda fallido a la vista.
        const agotado = d.attempts + 1 >= MAX_INTENTOS_ENCOLAR;
        await getDb()
          .update(rec)
          .set(
            agotado
              ? { status: "fallido", reason: "enqueue_error", detail: String(err instanceof Error ? err.message : err).slice(0, 300), resolvedAt: ahora }
              : { status: "pendiente", queuedAt: null }
          )
          .where(scoped(rec.organizationId, org, eq(rec.id, d.id), eq(rec.status, "encolado")));
      }
    }
  }

  // ¿Terminó? Nada por enviar ni en cola.
  const despues = (await contadoresDe(org, [id])).get(id) ?? contadoresVacios();
  if (despues.pendiente === 0 && despues.encolado === 0) {
    const cerrada = await getDb()
      .update(camp)
      .set({ status: "completada", finishedAt: ahora, nextBatchAt: null, updatedAt: ahora })
      .where(scoped(camp.organizationId, org, eq(camp.id, id), eq(camp.status, "en_curso")))
      .returning({ id: camp.id });
    if (cerrada.length > 0) await avisarFin(org, c.name, despues, deps);
  }
  return { encolados, omitidos };
}

async function avisarFin(org: string, nombre: string, c: ContadoresCampana, deps: CampanaDeps): Promise<void> {
  await deps.notify(org, {
    title: "Campaña terminada",
    message: `«${nombre}»: ${totalEscritos(c)} enviados, ${c.omitido} sin enviar y ${c.fallido} con fallo.`,
    category: "whatsapp",
    link: "/automatizaciones/segmentos/campanas",
  });
}

/* ─── El barrido ─── */

/** Cada cuántas pasadas se concilian las pausadas y las terminadas (lo que mira es la conversión, que no urge). */
const CONCILIAR_INACTIVAS_CADA_MS = 5 * 60_000;
const BARRIDO_MAX_ACTIVAS = 200;
const BARRIDO_MAX_INACTIVAS = 50;

/**
 * Una pasada: arranca las programadas que ya tocan, avanza un lote de cada campaña en curso a la que le toca y, cada
 * 5 min, concilia las pausadas y las terminadas hace poco. Nunca lanza (una campaña con problemas no frena a las demás).
 *
 * Lo urgente va primero y por turno de vencimiento (la que lleva más tiempo esperando, antes), de modo que ninguna
 * organización con muchas campañas deja fuera a otra. Las inactivas ya no se recorren en cada pasada de 30 s.
 */
export async function tickCampanas(
  ahora: Date = new Date(),
  deps: CampanaDeps = dbCampanaDeps,
  opts: { inactivas?: boolean } = {}
): Promise<{ campanas: number; encolados: number }> {
  let campanas = 0;
  let encolados = 0;
  try {
    const conInactivas = opts.inactivas ?? Math.floor(ahora.getTime() / 30_000) % (CONCILIAR_INACTIVAS_CADA_MS / 30_000) === 0;
    // La lista de a quién recorrer (como los demás barridos): cada campaña se trata luego con su organización.
    const activas = await getDb()
      .select({ id: camp.id, org: camp.organizationId, status: camp.status, nextBatchAt: camp.nextBatchAt })
      .from(camp)
      .where(and(inArray(camp.status, ["en_curso", "programada"]), or(isNull(camp.nextBatchAt), lte(camp.nextBatchAt, ahora))))
      .orderBy(sql`${camp.nextBatchAt} asc nulls first`, asc(camp.id))
      .limit(BARRIDO_MAX_ACTIVAS);
    const inactivas = conInactivas
      ? await getDb()
          .select({ id: camp.id, org: camp.organizationId, status: camp.status, nextBatchAt: camp.nextBatchAt })
          .from(camp)
          .where(
            or(
              eq(camp.status, "pausada"),
              and(inArray(camp.status, ["completada", "cancelada"]), gt(camp.finishedAt, new Date(ahora.getTime() - VENTANA_CONVERSION_DIAS * 86_400_000)))
            )
          )
          .orderBy(sql`random()`)
          .limit(BARRIDO_MAX_INACTIVAS)
      : [];
    const vivas = [...activas, ...inactivas];
    for (const v of vivas) {
      try {
        if (v.status === "programada") {
          if (!loteVencido(v.nextBatchAt, ahora)) continue;
          const pasa = await getDb()
            .update(camp)
            .set({ status: "en_curso", updatedAt: ahora })
            .where(scoped(camp.organizationId, v.org, eq(camp.id, v.id), eq(camp.status, "programada")))
            .returning({ id: camp.id });
          if (pasa.length === 0) continue;
        }
        if (v.status === "programada" || v.status === "en_curso") {
          campanas++;
          encolados += (await avanzarCampana(v.org, v.id, deps)).encolados;
        } else {
          await conciliarCampana(v.org, v.id, ahora);
        }
      } catch (err) {
        console.error(`[campañas] la campaña ${v.id} falló en el barrido:`, err);
      }
    }
  } catch (err) {
    console.error("[campañas] el barrido falló:", err);
  }
  return { campanas, encolados };
}
