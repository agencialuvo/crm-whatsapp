import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { getAttributionForConversation } from "@/server/attribution/store";
import { atribucionEnabled } from "@/server/attribution/flag";
import { bookingTargetOf } from "@/lib/ad-flow";
import { getAdFlowContext } from "@/server/ai/ad-flow-context";
import { scoped } from "@/lib/db/tenant";
import { moveLeadToStage as moveLeadThroughHistory } from "@/server/leads/stage-history";
import { getEnv } from "@/lib/env";
import { chatJson, type ChatMessage } from "@/lib/ai";
import { isAiConfiguredFor } from "@/lib/ai/provider";
import { publish } from "@/server/events/bus";
import { isWindowOpen } from "@/server/inbox/window";
import { textFits, windowMsFor } from "@/server/channels/capabilities";
import { SendError, sendText } from "@/server/inbox/send";
import {
  agentActionSchema,
  degradeAction,
  resolveStage,
  type AgentActionType,
} from "@/server/ai/actions";
import { HANDOFF_BACKUP_ACK, matchesHandoffIntent } from "@/server/ai/handoff";
import {
  buildAgentSystemPrompt,
  buildTurnTail,
} from "@/server/ai/prompts";
import {
  atendidoPorPersona,
  debidosVigentes,
  ordenarParaElTurno,
  quedanDebidos,
} from "@/server/ai/orden-turno";
import { agendaEnabled } from "@/server/agenda/flag";
import { bookSlot, offerSlots, rescheduleSlot } from "@/server/agenda/agent";
import { bookableStaff } from "@/server/agenda/availability";
import { getOffers, mapaDeHuecosParaModelo } from "@/server/agenda/offers";
import { salonEnabled } from "@/server/business/flag";
import { getPlanAccess } from "@/server/business/saas-guard";
import { notifyHandoff } from "@/server/notifications/service";
import { getComboTriggerInstruction } from "@/server/ai/barbershop-context";
import { loadCatalogIndex } from "@/server/ai/catalog-index";
import { registrarInteresDelAgente } from "@/server/segments/contact-interest";
import {
  chooseBookingTarget,
  EMPTY_CATALOG_INDEX,
  findCatalogItem,
  hasSendableGallery,
  type CatalogIndex,
} from "@/lib/agent/catalog-index";
import { sendGalleryMedia } from "@/server/ai/gallery-send";
import { createPacer, resolveAgentPacing, type Pacer } from "@/lib/agent/pacing";
import { sendTypingIndicator } from "@/server/whatsapp/typing";
import { pacingEnv } from "@/server/ai/pacing";
import { isConversationSilenced } from "@/server/ai/ignored";
import { beginAiTurnMeter } from "@/server/ai/metering";
import { loadTemporalContext } from "@/server/ai/turn-context";
import { appendAiNote } from "@/lib/agent/notes";
import { textoParaModelo } from "@/lib/agent/history";
import { partirParaCanal } from "@/lib/agent/split";
import { a12Horas } from "@/lib/agent/hora-12";
import { renderKbForPrompt } from "@/lib/kb-budget";
import { revalidarTurno } from "@/server/ai/turn-guard";
import { revalidarEntrega } from "@/server/ai/entrega-guard";
import { loadFichaCliente } from "@/server/ai/client-context";
import { marcarEntranteAtendido } from "@/server/ai/atendido";
import { topeHorarioSuperado, topesDeCosto } from "@/server/ai/tope";
import { decidirFalloDelModelo } from "@/lib/agent/falla-modelo";
import { avisarAgenteSinRespuesta } from "@/server/ai/outage";
import { reforzarExclusivo } from "@/server/ai/exclusive-guard";
import { esperaPorAutomatizacion } from "@/server/ai/automation-priority";

/**
 * Turno del agente (FR-021..FR-025).
 *
 * Coalesce + lock in-process por conversación: ráfagas de mensajes → UNA
 * respuesta; nunca dos turnos simultáneos; lo que llega durante un turno
 * re-encola exactamente un turno más. Suficiente para el monolito de una
 * instancia (sin colas externas — Constitución II).
 *
 * LIMITACIÓN CONOCIDA: el agrupado vive en memoria. Si el proceso se reinicia
 * durante la espera del debounce (`AGENT_COALESCE_MS`) o a mitad de un turno,
 * ese turno se pierde y el mensaje queda en la Bandeja sin respuesta de la IA
 * (no se reintenta al arrancar). Tampoco sirve con varias réplicas: cada una
 * tendría su propio mapa. Es una decisión de diseño del monolito, no un error.
 *
 * 025 — La entrada lleva además qué entrantes DEBE el siguiente turno. Lo que
 * el cliente escribe mientras el modelo piensa queda, por hora, antes de la
 * respuesta que sale de ese turno; sin esa cuenta el turno siguiente lee una
 * conversación que termina en su propia respuesta. Es la misma memoria que el
 * despacho guarda en `dispatch.message_ids`, aquí en proceso, como `pending`.
 */

type CoalesceEntry = {
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  pending: boolean;
  /** Entrantes anotados para el siguiente turno. */
  debidos: Set<string>;
  /** A1 — Reintentos diferidos ya hechos por una caída pasajera del proveedor (tope: `ESPERAS_REINTENTO_MS`). */
  fallos: number;
  /** Cuánto lleva esperando (ms) a que una automatización del contacto termine de hablar; tiene tope. */
  esperaAutomatizacion?: number;
};

const globalForAgent = globalThis as unknown as {
  __agentCoalesce?: Map<string, CoalesceEntry>;
};

function coalesceMap(): Map<string, CoalesceEntry> {
  if (!globalForAgent.__agentCoalesce) {
    globalForAgent.__agentCoalesce = new Map();
  }
  return globalForAgent.__agentCoalesce;
}

/**
 * Punto de entrada con debounce (mensajes entrantes reales). `messageId` es
 * el entrante que lo provoca.
 */
export function scheduleAgentTurn(
  conversationId: string,
  messageId: string,
  /** La espera de agrupación del negocio (`loadAgentPacing`); sin ella, la del entorno. */
  delayMs?: number
): void {
  const map = coalesceMap();
  const entry = map.get(conversationId) ?? {
    timer: null,
    running: false,
    pending: false,
    debidos: new Set<string>(),
    fallos: 0,
  };
  map.set(conversationId, entry);
  entry.debidos.add(messageId);

  if (entry.running) {
    entry.pending = true; // se re-encola al terminar el turno actual
    return;
  }
  if (entry.timer) clearTimeout(entry.timer);
  const delay = delayMs ?? getEnv().AGENT_COALESCE_MS;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void executeTurn(conversationId);
  }, delay);
}

/** A5 — ¿Hay un turno agendado, corriendo o esperando un reintento para esta conversación? El barrido no la pisa. */
export function turnoEnCurso(conversationId: string): boolean {
  return coalesceMap().has(conversationId);
}

async function executeTurn(conversationId: string): Promise<void> {
  const map = coalesceMap();
  const entry = map.get(conversationId);
  if (!entry || entry.running) return;

  // Prioridad de las automatizaciones: si el contacto tiene tareas de flujo que tocan ya (por anuncio, lead nuevo, la
  // respuesta a una espera…), el flujo habla primero y el agente continúa después, sin repetir lo que el flujo dijo.
  // Con tope: pasado, o sin tareas aplicables, el agente actúa con normalidad.
  const espera = await esperaPorAutomatizacion(conversationId, entry.esperaAutomatizacion ?? 0);
  // Mientras se consultaba pudo llegar otro turno (re-programado o iniciado): ese manda.
  if (entry.running || entry.timer) return;
  if (espera.esperar) {
    // La retención de un flujo (0117) tiene su propio tope (10 min desde que arrancó): no gasta el de las tareas.
    if (!espera.retencion) entry.esperaAutomatizacion = (entry.esperaAutomatizacion ?? 0) + espera.enMs;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void executeTurn(conversationId);
    }, espera.enMs);
    return;
  }

  entry.running = true;
  // Lo anotado hasta aquí es de ESTE turno. Lo que entre desde ahora cae en
  // un conjunto nuevo: es lo que, al terminar, puede seguir debiéndose.
  const deEsteTurno = [...entry.debidos];
  entry.debidos = new Set();
  let leido: TurnoLeido | undefined;
  try {
    leido = await runAgentTurn(conversationId, { debidos: deEsteTurno, fallosPrevios: entry.fallos });
  } catch (err) {
    console.error("[agente] turno falló:", err);
  } finally {
    entry.running = false;
    // A1 — El proveedor falló de forma pasajera: el MISMO turno se reintenta más tarde. La entrada se queda en el
    // mapa (con su conteo de fallos y todo lo debido); si el cliente escribe mientras tanto, `scheduleAgentTurn`
    // adelanta el reintento con la espera de agrupado.
    if (leido?.reintento) {
      for (const id of deEsteTurno) entry.debidos.add(id);
      entry.fallos += 1;
      const espera = entry.pending ? getEnv().AGENT_COALESCE_MS : leido.reintento.enMs;
      entry.pending = false;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        entry.timer = null;
        void executeTurn(conversationId);
      }, espera);
    } else {
      // A5 — El turno cerró leyendo (contestó o decidió callar): ese entrante cuenta como atendido y el barrido
      // durable no lo retoma. Un reintento (de arriba) o un turno que ni llegó a leer NO marcan.
      if (leido?.organizationId && leido.ultimoEntrante) {
        await marcarEntranteAtendido(leido.organizationId, conversationId, leido.ultimoEntrante);
      }
      // Si el turno no llegó a leer (falló, o se calló antes de abrir el
      // historial), lo que traía se sigue debiendo.
      if (!leido) for (const id of deEsteTurno) entry.debidos.add(id);
      // Y si leyó, lo que entró mientras tanto y alcanzó a ver ya está
      // atendido: repetir el turno sería contestarle dos veces.
      const quedan = quedanDebidos(entry.debidos, leido?.vistos);
      entry.debidos = new Set(quedan);
      const repetir = entry.pending && quedan.length > 0;
      entry.pending = false;
      if (repetir) {
        void executeTurn(conversationId);
      } else {
        map.delete(conversationId);
      }
    }
  }
}

/** Lo que el turno alcanzó a leer. Ausente si no llegó a abrir el historial. */
export type TurnoLeido = {
  vistos: string[];
  /** A5 — Organización y último entrante leído: con ellos `executeTurn` marca el entrante como atendido. */
  organizationId?: string;
  ultimoEntrante?: string;
  /** A1 — El proveedor falló de forma pasajera y no se traspasó: el coalesce reintenta este turno en `enMs`. */
  reintento?: { enMs: number };
};

/**
 * Bloque 2 — El anuncio por el que «llegó» una conversación del Laboratorio. Solo vale con `is_test`: el
 * Laboratorio no escribe filas de `ad_attribution` (las leen Ajustes → Anuncios, las automatizaciones por
 * anuncio y el catálogo de Meta, y una simulación no debe tocar nada de eso).
 */
export type AnuncioSimulado = { sourceId: string; headline: string | null; body: string | null };

/**
 * Ejecuta UN turno del agente ahora (el Laboratorio lo llama directo, con
 * debounce 0 y sin pasar por el coalesce).
 *
 * 025 — `debidos` son los entrantes que este turno tiene que atender; solo los
 * pasa el coalesce. Devuelve qué entrantes leyó: quien lo llamó lo compara con
 * lo que entró mientras el modelo pensaba, que el turno no pudo ver.
 */
export async function runAgentTurn(
  conversationId: string,
  opciones: {
    debidos?: readonly string[];
    anuncioSimulado?: AnuncioSimulado | null;
    /** A1 — Reintentos diferidos que ya se hicieron para este turno (solo los pasa el coalesce). */
    fallosPrevios?: number;
  } = {}
): Promise<TurnoLeido | undefined> {
  const db = getDb();
  const convRows = await db
    .select()
    .from(schema.conversation)
    .where(eq(schema.conversation.id, conversationId))
    .limit(1);
  const conversation = convRows[0];
  if (!conversation) return;
  const organizationId = conversation.organizationId;

  // ¿Esta organización tiene IA? Lo guardado en Ajustes → IA, o si no, el
  // entorno. Sin proveedor, o con la llave pausada por el proveedor, el
  // mensaje se queda en la bandeja para que lo atienda una persona — y el
  // dueño ve el motivo en el banner y en Ajustes → IA. Va ANTES de cualquier
  // efecto (traspasos por ventana o por frase): sin IA no hay turno.
  if (!(await isAiConfiguredFor(organizationId))) return;

  // Condiciones de silencio: handoff activo o IA apagada en la conversación.
  if (conversation.handoffAt || !conversation.aiEnabled) return;

  const profileRows = await db
    .select()
    .from(schema.agentProfile)
    .where(scoped(schema.agentProfile.organizationId, organizationId))
    .limit(1);
  const profile = profileRows[0];
  if (!profile) return;
  // El toggle global aplica a conversaciones reales; el Laboratorio evalúa el
  // comportamiento configurado aunque el agente aún no esté encendido.
  if (!conversation.isTest && !profile.enabled) return;

  // Números ignorados: red de seguridad. `maybeRunAgentTurn` ya filtra antes de programar, pero un turno que se
  // programó (el debounce espera unos segundos) ANTES de que el dueño agregara el número llega hasta aquí. Se calla
  // sin traspaso ni acuse, y también si la lista no se pudo consultar. El Laboratorio no la aplica: sus contactos
  // son sintéticos.
  if (!conversation.isTest && (await isConversationSilenced(organizationId, conversationId))) return;

  // De qué anuncio llegó (si llegó de uno). Es contexto: si la consulta falla, el turno sigue sin él.
  // Bloque 2 — En el Laboratorio, el anuncio simulado de la corrida; en producción nunca (no es `is_test`).
  const attribution =
    conversation.isTest && opciones.anuncioSimulado
      ? opciones.anuncioSimulado
      : await getAttributionForConversation(organizationId, conversationId).catch((err) => {
          console.error("[agente] no se pudo leer el anuncio de origen:", err);
          return null;
        });

  // Enrutamiento por anuncio: si ese anuncio tiene un flujo activo, el agente persigue SU servicio u oferta.
  // Apagada `ATRIBUCION` no consulta nada; y un fallo degrada al comportamiento genérico del anuncio.
  const adFlow =
    attribution?.sourceId && atribucionEnabled()
      ? await getAdFlowContext(organizationId, attribution.sourceId).catch((err) => {
          console.error("[agente] no se pudo resolver el enrutamiento por anuncio:", err);
          return null;
        })
      : null;

  const recientes = await db
    .select()
    .from(schema.message)
    .where(
      scoped(
        schema.message.organizationId,
        organizationId,
        eq(schema.message.conversationId, conversationId)
      )
    )
    .orderBy(desc(schema.message.createdAt))
    .limit(20);
  recientes.reverse();
  // Por id y no solo «los últimos 20»: un mensaje debido que ya no quepa en
  // esa ventana seguiría debiéndose después de cada turno.
  const debidos = opciones.debidos?.length
    ? await db
        .select()
        .from(schema.message)
        .where(
          scoped(
            schema.message.organizationId,
            organizationId,
            and(
              eq(schema.message.conversationId, conversationId),
              eq(schema.message.direction, "in"),
              inArray(schema.message.id, [...opciones.debidos])
            )
          )
        )
    : [];
  const vigentes = debidosVigentes(recientes, debidos);
  const history = ordenarParaElTurno(recientes, vigentes);
  const lastInbound = [...history].reverse().find((m) => m.direction === "in");
  if (!lastInbound) return;
  const leido: TurnoLeido = {
    vistos: history.filter((m) => m.direction === "in").map((m) => m.id),
    organizationId,
    ultimoEntrante: lastInbound.id,
  };

  // Una persona contestó desde la bandeja antes de que este turno arrancara:
  // lo que lo provocó ya está atendido. Solo en el camino del coalesce (el
  // que trae debidos); el Laboratorio no tiene quien conteste a mano.
  if (opciones.debidos && !vigentes.length && atendidoPorPersona(recientes)) {
    return leido;
  }

  // Ventana cerrada: el agente JAMÁS envía texto libre → handoff 'ventana'.
  if (
    !conversation.isTest &&
    !isWindowOpen(
      conversation.lastInboundAt,
      new Date(),
      windowMsFor(conversation.channel)
    )
  ) {
    await applyHandoff(conversationId, organizationId, "ventana");
    return leido;
  }

  // Patrón de respaldo ANTES del LLM (FR-022). Avisa y traspasa, en el mismo
  // orden que el camino del modelo (`farewell` y luego handoff): callar ante
  // quien pide una persona se lee como que el bot dejó de contestar.
  if (lastInbound.text && matchesHandoffIntent(lastInbound.text)) {
    await acknowledgeHandoff(conversation);
    await applyHandoff(conversationId, organizationId, "cliente");
    return leido;
  }

  // El ritmo de este negocio (su perfil, o el entorno). «Escribiendo…» mientras el modelo piensa: solo en una
  // conversación real de WhatsApp y si el negocio lo encendió. Best-effort y sin esperar: si falla, el turno sigue.
  const ritmo = resolveAgentPacing(profile, pacingEnv());
  if (ritmo.typingIndicator && !conversation.isTest && conversation.channel === "whatsapp") {
    void sendTypingIndicator(organizationId, conversationId).catch(() => {});
  }

  const kb = await db
    .select()
    .from(schema.kbEntry)
    .where(scoped(schema.kbEntry.organizationId, organizationId))
    .orderBy(asc(schema.kbEntry.createdAt));
  const stages = await db
    .select({ id: schema.pipelineStage.id, name: schema.pipelineStage.name })
    .from(schema.pipelineStage)
    .where(scoped(schema.pipelineStage.organizationId, organizationId))
    .orderBy(asc(schema.pipelineStage.position));

  // Mejora 5 — Un conocimiento por encima del tope se recorta en el prompt: que quede registrado.
  const kbOmitidas = renderKbForPrompt(kb).omitted;
  if (kbOmitidas > 0) {
    console.warn(
      `[agente] ${organizationId}: el conocimiento pasa del tope; ${kbOmitidas} entrada(s) no entran al prompt.`
    );
  }

  // La agenda del agente exige la bandera Y que el plan la incluya (sin plan, sin restricción).
  const agenda = agendaEnabled() && (await getPlanAccess(organizationId).then((a) => a.unrestricted || a.modules.includes("agenda")));

  /**
   * 015 — Los huecos vigentes, con su instante exacto.
   *
   * `book_slot` exige el `startUtc` y `findOffered` compara por epoch, sin
   * tolerancia. Pero al modelo solo le llegaban el prompt y el historial de
   * TEXTO, donde están las etiquetas que leyó el cliente —«lun 7 sep, 11:00»—
   * sin año, sin zona y sin la fecha de hoy. Con eso, acertar el instante era
   * cuestión de suerte: el rechazo caía siempre en `slot_not_offered`, cuyo
   * texto es fijo, y la conversación se quedaba en bucle repitiendo la lista.
   *
   * Es un agujero de INTEGRACIÓN: las pruebas de contrato pasan porque
   * inyectan el ISO correcto, que es justo lo que el modelo no tenía.
   *
   * Sin oferta vigente no se añade nada, así que el modelo sigue obligado a
   * ofrecer antes de reservar. Se entrega el catálogo COMPLETO, no solo los
   * tres que se enseñaron: si el cliente pide otro día, ese hueco ya estaba
   * registrado como ofrecido y ahora el modelo también lo conoce.
   *
   * Reportado por @Diony7004 en #50, con el diagnóstico ya hecho.
   */
  const ofertas = agenda ? await getOffers(organizationId, conversationId) : [];
  const mapaDeHuecos = mapaDeHuecosParaModelo(ofertas);
  // Quiénes reciben citas: el modelo solo puede pedir «con Ana» si sabe que Ana existe (y su id). Un fallo
  // aquí deja al agente sin esa opción, no sin agenda.
  const equipoAgenda = agenda
    ? await bookableStaff(organizationId).catch((err) => {
        console.error("[agente] no se pudo leer el equipo de la agenda:", err);
        return [] as { id: string; name: string }[];
      })
    : [];
  // Índice corto del catálogo (precio, duración y galería por servicio u oferta, con referencias `s1`/`o1` para
  // agendar con su duración real y para enviar su galería). Con un anuncio EXCLUSIVO, solo el ítem del anuncio (y
  // nada si el anuncio no tiene ítem). Con el módulo de servicios o la agenda; un fallo deja el turno sin índice.
  const exclusivo = adFlow?.exclusive
    ? adFlow.target
      ? { kind: adFlow.target.kind, id: adFlow.target.id }
      : null
    : undefined;
  const indice: CatalogIndex =
    (agenda || salonEnabled()) && exclusivo !== null
      ? await loadCatalogIndex(organizationId, { only: exclusivo }).catch((err) => {
          console.error("[agente] no se pudo leer el índice del catálogo:", err);
          return EMPTY_CATALOG_INDEX;
        })
      : EMPTY_CATALOG_INDEX;
  const mediaActions = hasSendableGallery(indice);

  /**
   * 031 — Módulo SALON: si el mensaje trae la palabra clave de un combo activo
   * (el texto que un anuncio de Meta/TikTok precarga), este turno recibe la
   * orden de saludar reconociendo la promoción. Apagado, no consulta nada. Un
   * fallo aquí degrada (el agente responde sin la instrucción), nunca tumba el turno.
   */
  // Con enrutamiento por anuncio la directiva del flujo ya fija el objetivo: no se duplica con la del combo.
  const instruccionCombo = salonEnabled() && !adFlow
    ? await getComboTriggerInstruction(organizationId, lastInbound.text).catch((err) => {
        console.error("[agente] no se pudo evaluar la oferta del anuncio:", err);
        return null;
      })
    : null;

  // Mejora 1 — El «ahora» del negocio (fecha, hora, zona y, con agenda, su horario). Nunca lanza.
  const temporal = await loadTemporalContext(organizationId, { agenda });
  // Mejora 10 — Los pies de foto de los adjuntos del historial (solo si hay adjuntos).
  const captions = await captionsDe(organizationId, history);
  // B1 — La ficha del cliente (nombre, etapa, notas, cita, baja). Contexto: nunca lanza y es la ÚLTIMA lectura previa al modelo.
  const fichaCliente = await loadFichaCliente(organizationId, conversation.contactId, { agenda });

  // D5 — Tope de mensajes de la IA por conversación y hora: alcanzado, no se llama al modelo ni se cobra. El turno
  // cuenta como leído (sin bucle) y el mensaje sigue en la Bandeja. El Laboratorio no lo aplica.
  if (!conversation.isTest && (await topeHorarioSuperado(organizationId, conversationId))) {
    console.warn(`[agente] ${conversationId}: tope de mensajes de la IA por hora alcanzado; el agente se calla.`);
    return leido;
  }

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: buildAgentSystemPrompt({
        profile,
        kb,
        stages,
        agenda,
        agendaStaff: equipoAgenda,
        catalogIndex: indice,
        mediaActions,
        anuncio: attribution ? { headline: attribution.headline, body: attribution.body } : null,
        adFlow,
      }),
    },
    // Mejora 10 — Ningún mensaje se descarta por no tener texto: una nota de voz o una foto llegan como un
    // marcador («[El cliente envió una imagen con este texto: …]») que el prompt enseña a manejar.
    ...history.flatMap((m) => {
      const content = textoParaModelo({
        direction: m.direction,
        type: m.type,
        text: m.text,
        caption: m.mediaAssetId ? (captions.get(m.mediaAssetId) ?? null) : null,
      });
      return content
        ? [{ role: m.direction === "in" ? ("user" as const) : ("assistant" as const), content }]
        : [];
    }),
    /**
     * Va AL FINAL, después del historial: es el estado de AHORA, y ponerlo
     * antes lo dejaría enterrado bajo la conversación en cuanto esta crezca.
     */
    // C1 — «Ahora» (fecha y hora), huecos, combo y, lo último que lee el modelo (029), el recordatorio del JSON.
    ...buildTurnTail({ contextoTemporal: temporal, fichaCliente, mapaDeHuecos, instruccionCombo }),
  ];

  // Monedas: ¿alcanza el saldo? Con el corte activo y sin saldo el agente se calla (sin traspaso ni acuse: el turno
  // cuenta como leído, así que tampoco hay bucle). Apagadas las monedas, no hace nada y no toca la base.
  const meter = await beginAiTurnMeter({
    organizationId,
    conversationId,
    lastInboundId: lastInbound.id,
    isTest: conversation.isTest,
    reintento: opciones.fallosPrevios,
  });
  if (meter.blocked) return leido;

  const esquemaTurno = agentActionSchema(agenda, mediaActions) as z.ZodType<AgentActionType>;
  const result = await chatJson(esquemaTurno, messages, {
    organizationId,
    usage: meter.usage,
    // D5 — Tope de salida del agente (0 = sin tope). El Laboratorio y el juez no lo usan.
    maxTokens: topesDeCosto().maxTokens || undefined,
  });
  if (!result.ok) {
    // Sin respuesta válida no hay cobro (`settle` solo cobra un `ok`); se asienta igual para la medición.
    await meter.settle(result);
    const decision = decidirFalloDelModelo({
      error: result.error,
      transient: result.transient,
      coalesce: !!opciones.debidos,
      fallosPrevios: opciones.fallosPrevios ?? 0,
    });
    if (decision.accion === "silencio") return leido;
    console.error(`[agente] fallo del proveedor (raw): ${result.detail}`);
    // A1 — Caída pasajera: no se traspasa, se reintenta (el coalesce programa la espera).
    if (decision.accion === "reintentar") return { ...leido, reintento: { enMs: decision.enMs } };
    // Fallo persistente del proveedor o salida imposible → escalar (FR-022). Si vienen de reintentos agotados,
    // sin aviso por conversación: un solo aviso agregado al equipo.
    await applyHandoff(conversationId, organizationId, "error", { notificar: !decision.agregado });
    if (decision.agregado) await avisarAgenteSinRespuesta(organizationId);
    return leido;
  }

  // Bloque 2 — Anuncio EXCLUSIVO: la directiva del prompt no basta como garantía. Se revisa lo que saldría
  // (otro servicio ofrecido o cotizado), con un reintento corregido y, si no basta, una respuesta segura.
  const turno = await reforzarExclusivo({
    organizationId,
    conversationId,
    adFlow,
    result,
    schema: esquemaTurno,
    messages,
    ultimoDelCliente: lastInbound.text,
    usage: meter.usage,
  });

  // Mejora 11 — La llamada al modelo (con reintentos) puede tardar minutos. Antes de actuar se relee el estado:
  // si apagaron la IA, la traspasaron, se apagó el agente o una persona contestó desde la Bandeja, el agente no
  // habla encima. Tampoco se cobra: no se entregó nada.
  const vigencia = await revalidarTurno({
    organizationId,
    conversationId,
    desde: lastInbound.createdAt,
  });
  if (!vigencia.ok) {
    console.info(
      `[agente] ${conversationId}: turno cancelado antes de enviar (${vigencia.motivo}); no se envía ni se cobra.`
    );
    return leido;
  }

  const entrega: EstadoEntrega = { fallo: false };
  await ejecutarAccion(
    {
      conversation,
      action: turno.data,
      agenda,
      equipoAgenda,
      indice,
      adFlow,
      stages,
      // La pausa del negocio entre los mensajes del turno (nunca antes del primero ni en el Laboratorio).
      // A4 — Tras una pausa (o entre medios de una galería) se revisa que el turno siga vigente.
      pacer: createPacer(ritmo.partPauseMs, {
        skip: conversation.isTest,
        revisar: async () => {
          const v = await revalidarEntrega({ organizationId, conversationId, desde: lastInbound.createdAt });
          if (!v.ok) {
            console.info(`[agente] ${conversationId}: entrega cortada a medias (${v.motivo}); lo que falta no se envía.`);
          }
          return v.ok;
        },
      }),
    },
    entrega
  );
  // Mejora 7 — Se cobra lo que llegó al cliente. Si el envío falló (y ya se traspasó y avisó al equipo), el
  // turno no se cobra; lo que el modelo gastó queda medido en `credit_usage` igual.
  // A4 — Un corte a medias NO es un fallo: lo ya enviado se entregó (se cobra) y no se traspasa ni se avisa.
  if (entrega.fallo) {
    console.warn(`[agente] ${conversationId}: la respuesta no se entregó; el turno no se cobra.`);
  } else {
    await meter.settle(result);
  }
  return leido;
}

type Conversation = typeof schema.conversation.$inferSelect;
/** `cortado` (A4) = la entrega se interrumpió porque el turno dejó de estar vigente; no es un fallo. */
type EstadoEntrega = { fallo: boolean; cortado?: boolean };

/** Mejora 10 — Pie de foto por adjunto. Contexto: un fallo deja los marcadores sin pie, nunca tumba el turno. */
async function captionsDe(
  organizationId: string,
  mensajes: readonly { mediaAssetId: string | null }[]
): Promise<Map<string, string>> {
  const ids = [...new Set(mensajes.map((m) => m.mediaAssetId).filter((id): id is string => !!id))];
  if (ids.length === 0) return new Map();
  try {
    const rows = await getDb()
      .select({ id: schema.mediaAsset.id, caption: schema.mediaAsset.caption })
      .from(schema.mediaAsset)
      .where(scoped(schema.mediaAsset.organizationId, organizationId, inArray(schema.mediaAsset.id, ids)));
    return new Map(rows.filter((r) => r.caption).map((r) => [r.id, r.caption!]));
  } catch (err) {
    console.error("[agente] no se pudieron leer los pies de foto del historial:", err);
    return new Map();
  }
}

/** La acción validada del modelo, ejecutada. `entrega.fallo` = algún mensaje no llegó al cliente. */
async function ejecutarAccion(
  ctx: {
    conversation: Conversation;
    action: AgentActionType;
    agenda: boolean;
    equipoAgenda: { id: string; name: string }[];
    /** El índice del catálogo de este turno (referencias cortas → servicio u oferta, duración y galería). */
    indice: CatalogIndex;
    adFlow: Awaited<ReturnType<typeof getAdFlowContext>> | null;
    stages: { id: string; name: string }[];
    /** El ritmo del turno: la pausa antes de cada envío salvo el primero. */
    pacer: Pacer;
  },
  entrega: EstadoEntrega
): Promise<void> {
  const { conversation, agenda, equipoAgenda, indice, adFlow, stages, pacer } = ctx;
  const organizationId = conversation.organizationId;
  const conversationId = conversation.id;
  let action = ctx.action;
  const entregar = async (text: string, opts: { traspasarSiFalla?: boolean } = {}) => {
    const r = await deliverReply(conversation, text, { ...opts, pacer });
    if (r === "cortado") entrega.cortado = true;
    else if (r !== "entregado") entrega.fallo = true;
  };

  // Segmentos (Paso 2) — El servicio u oferta que el cliente nombró (pidió fotos, horarios o reservar) es su interés,
  // lo agende o no. Solo referencias del índice de ESTE turno; nunca el Laboratorio. Contexto: no espera ni lanza.
  if (
    !conversation.isTest &&
    (action.action === "send_media" || action.action === "offer_slots" || action.action === "book_slot") &&
    "itemId" in action &&
    action.itemId &&
    !(action.action === "offer_slots" && action.reschedule)
  ) {
    const nombrado = findCatalogItem(indice.items, action.itemId);
    if (nombrado) {
      void registrarInteresDelAgente({
        organizationId,
        contactId: conversation.contactId,
        conversationId,
        kind: nombrado.kind,
        itemId: nombrado.id,
      });
    }
  }

  // Fotos o videos de la galería de un ítem del índice. Una referencia que no está en el índice de ESTE turno (o un
  // ítem sin galería que enviar) degrada a texto: nunca se envía algo que el sistema no le dio al modelo.
  if (action.action === "send_media") {
    const item = findCatalogItem(indice.items, action.itemId);
    if (!item || item.galleryCount === 0) {
      action = degradeAction(action);
    } else {
      if (action.reply) {
        await entregar(action.reply);
        if (entrega.fallo || entrega.cortado) return;
      }
      try {
        const r = await sendGalleryMedia({ conversation, item, count: action.count, pacer });
        if (r.outcome === "window_closed") {
          if (r.sent === 0 && !action.reply) entrega.fallo = true;
          await applyHandoff(conversationId, organizationId, "ventana").catch((e) =>
            console.error(`[agente] no se pudo traspasar ${conversationId} por ventana:`, e)
          );
          return;
        }
        if (r.outcome === "cut") {
          entrega.cortado = true;
          if (r.sent > 0) {
            publish(organizationId, { type: "conversation.updated", data: { conversation: { id: conversationId } } });
          }
          return;
        }
        if (r.sent > 0) {
          publish(organizationId, { type: "conversation.updated", data: { conversation: { id: conversationId } } });
        } else if (!action.reply) {
          // Nada que enviar (ya se le envió todo, el tope de la conversación o un fallo): que no se quede sin respuesta.
          await entregar(`Por ahora no tengo más fotos o videos de «${item.name}» para compartirte. ¿Te ayudo con algo más?`);
        }
      } catch (err) {
        console.error(`[agente] no se pudo enviar la galería de «${item.name}» en ${conversationId}:`, err);
        if (!action.reply) {
          await entregar(`Ahora mismo no pude enviarte las fotos o videos de «${item.name}». ¿Te ayudo con algo más?`);
        }
      }
      return;
    }
  }

  // 015 — Agenda. Un fallo del motor degrada el turno (el agente responde sin
  // agendar), nunca lo tumba: quedarse callado es peor que no agendar.
  if (action.action === "offer_slots" || action.action === "book_slot" || action.action === "reschedule_booking") {
    if (!agenda) {
      action = degradeAction(action);
    } else {
      try {
        // «Con Ana»: solo un id que el sistema le dio; uno inventado se ignora (atiende quien esté libre).
        const pedido = "staffId" in action ? action.staffId : undefined;
        const staffId = pedido && equipoAgenda.some((m) => m.id === pedido) ? pedido : undefined;
        // D7 — El servicio u oferta que el modelo nombró al RESERVAR (solo referencias del índice de este turno).
        const itemPedido =
          action.action === "book_slot" && action.itemId ? findCatalogItem(indice.items, action.itemId) : undefined;
        const turn =
          action.action === "reschedule_booking"
            ? await rescheduleSlot({
                organizationId,
                conversationId,
                startUtc: action.startUtc,
                confirmation: action.reply,
              })
            : action.action === "offer_slots"
              ? await offerSlots({
                  organizationId,
                  conversationId,
                  intro: action.reply,
                  // Etapa 2.2 — Se ofrece lo que cabe ENTERO para lo que se agenda (su duración real y quién lo da):
                  // el que nombró el modelo, o el del anuncio. La oferta lo recuerda y la reserva usa exactamente eso.
                  ...chooseBookingTarget({
                    adFlow,
                    itemRef: action.itemId,
                    items: indice.items,
                  }),
                  staffId,
                  // Mover la cita vigente: el objetivo sale de esa cita, no del modelo ni del anuncio.
                  reschedule: action.reschedule === true,
                })
              : await bookSlot({
                  organizationId,
                  conversationId,
                  startUtc: action.startUtc,
                  confirmation: action.reply,
                  // Respaldo para una oferta sin objetivo guardado (anterior a la 0105): el del anuncio. Si la
                  // oferta lo guardó, `createSessionBooking` reserva con el suyo (servicio, duración y profesional).
                  ...bookingTargetOf(adFlow),
                  staffId,
                  pedido: itemPedido
                    ? {
                        ...(itemPedido.kind === "service" ? { serviceId: itemPedido.id } : { comboId: itemPedido.id }),
                        ...(itemPedido.durationMinutes ? { durationMinutes: itemPedido.durationMinutes } : {}),
                      }
                    : undefined,
                });
        // Más de una cita vigente, o la cita ya se movió el máximo de veces: se avisa y lo toma una persona.
        if (turn.handoff) {
          await entregar(turn.text, { traspasarSiFalla: false });
          await applyHandoff(conversationId, organizationId, "modelo");
          return;
        }
        await entregar(turn.text);
        if (turn.ok) {
          publish(organizationId, {
            type: "conversation.updated",
            data: { conversation: { id: conversationId } },
          });
        }
        return;
      } catch (err) {
        console.error(`[agente] el motor de agenda falló: ${err}`);
        action = degradeAction(action);
      }
    }
  }

  if (action.action === "move_stage") {
    const stage = resolveStage(action.stage, stages);
    if (!stage) {
      action = degradeAction(action);
    } else {
      await moveLeadToStage(organizationId, conversation.contactId, stage.id);
      publish(organizationId, {
        type: "conversation.updated",
        data: { conversation: { id: conversationId } },
      });
      if (action.reply) await entregar(action.reply);
      return;
    }
  }

  switch (action.action) {
    case "none":
      return;
    case "reply":
      await entregar(action.text);
      return;
    case "update_lead":
      await appendLeadNote(organizationId, conversation.contactId, action.note);
      if (action.reply) await entregar(action.reply);
      return;
    case "handoff":
      // El traspaso va igual: si la despedida no sale, no se traspasa dos veces por «error».
      if (action.farewell) await entregar(action.farewell, { traspasarSiFalla: false });
      await applyHandoff(conversationId, organizationId, "modelo");
      return;
  }
}

/**
 * Entrega la respuesta: envío real o persistencia sandbox (is_test). Nunca lanza.
 *
 * Mejora 7 — La respuesta se parte para que quepa en el canal (WhatsApp: 4096 caracteres; hasta
 * `MAX_PARTES_RESPUESTA` mensajes). Si el envío falla por algo que no sea la ventana cerrada o el tope de
 * mensajes del canal, se registra con su código y se traspasa por `error` (eso avisa al equipo): nadie se
 * queda sin respuesta en silencio. `traspasarSiFalla: false` cuando quien llama traspasa igual después.
 */
async function deliverReply(
  conversation: Conversation,
  text: string,
  /** `pacer` = el ritmo del turno (pausa entre mensajes); sin él, sin pausa. */
  opts: { traspasarSiFalla?: boolean; pacer?: Pacer } = {}
): Promise<"entregado" | "fallido" | "cortado"> {
  // Ninguna hora en 24 h llega al cliente, la haya escrito el sistema o el modelo.
  const partes = partirParaCanal(a12Horas(text), (t) => textFits(conversation.channel, t));
  if (conversation.isTest) {
    for (const parte of partes) {
      if ((await opts.pacer?.()) === false) return "cortado";
      await persistTestOutbound(conversation, parte);
    }
    return "entregado";
  }
  for (const [i, parte] of partes.entries()) {
    if ((await opts.pacer?.()) === false) return "cortado";
    try {
      await sendText({
        conversationId: conversation.id,
        organizationId: conversation.organizationId,
        text: parte,
        aiGenerated: true,
      });
    } catch (err) {
      if (err instanceof SendError && err.code === "window_closed") {
        await applyHandoff(conversation.id, conversation.organizationId, "ventana").catch((e) =>
          console.error(`[agente] no se pudo traspasar ${conversation.id} por ventana:`, e)
        );
        return "fallido";
      }
      // 022 — El canal ya no admite más mensajes hasta que el cliente escriba
      // (el tope de TikTok). No se traspasa: dejaría la IA en pausa para siempre
      // por algo que se arregla solo con el siguiente mensaje del cliente.
      if (err instanceof SendError && err.code === "message_limit") {
        console.warn(
          `[agente] ${conversation.id}: ${err.message}. No se envía y la IA sigue activa.`
        );
        return "fallido";
      }
      const codigo = err instanceof SendError ? err.code : "inesperado";
      console.error(
        `[agente] no se pudo enviar la respuesta de la IA en ${conversation.id} (parte ${i + 1}/${partes.length}, ${codigo}):`,
        err instanceof Error ? err.message : err
      );
      if (opts.traspasarSiFalla !== false) {
        await applyHandoff(conversation.id, conversation.organizationId, "error").catch((e) =>
          console.error(`[agente] tampoco se pudo traspasar ${conversation.id}:`, e)
        );
      }
      return "fallido";
    }
  }
  return "entregado";
}

/**
 * FR-022 — El acuse del patrón de respaldo, antes de traspasar.
 *
 * Sale por `deliverReply`, el mismo camino que el `farewell` del modelo, así
 * que hereda sus garantías: una conversación del Laboratorio lo persiste sin
 * tocar la API, y con la ventana de 24 h cerrada no sale texto libre (el turno
 * ya traspasó por `ventana` antes de llegar aquí, y el emisor lo rechazaría
 * igual). Tampoco se repite si el turno vuelve a correr: el traspaso deja
 * `handoffAt` puesto y el turno siguiente se calla en la primera comprobación,
 * igual que tras el `farewell`.
 *
 * Lo único que cambia respecto a ese camino: si el envío falla, el traspaso
 * se aplica IGUAL (y una sola vez, por `cliente`). Quien pidió una persona tiene
 * que llegar a una aunque el aviso no haya salido; dejarlo con la IA encendida
 * sería peor que el silencio.
 */
async function acknowledgeHandoff(conversation: Conversation): Promise<void> {
  try {
    const r = await deliverReply(conversation, HANDOFF_BACKUP_ACK, { traspasarSiFalla: false });
    if (r !== "entregado") {
      console.error(`[agente] el acuse del traspaso no salió en ${conversation.id}; se traspasa igual.`);
    }
  } catch (err) {
    console.error(
      `[agente] el acuse del traspaso no salió en ${conversation.id}; se traspasa igual:`,
      err
    );
  }
}

/** Mensaje saliente del sandbox: se persiste, JAMÁS toca la API (FR-031). */
async function persistTestOutbound(
  conversation: Conversation,
  text: string
): Promise<void> {
  const db = getDb();
  await db.insert(schema.message).values({
    id: newId("message"),
    organizationId: conversation.organizationId,
    conversationId: conversation.id,
    direction: "out",
    type: "text",
    text,
    status: "sent",
    aiGenerated: true,
    origin: "ai",
  });
  await db
    .update(schema.conversation)
    .set({ lastMessageAt: new Date(), updatedAt: new Date() })
    .where(
      scoped(
        schema.conversation.organizationId,
        conversation.organizationId,
        eq(schema.conversation.id, conversation.id)
      )
    );
}

export async function applyHandoff(
  conversationId: string,
  organizationId: string,
  reason: "cliente" | "modelo" | "error" | "ventana",
  opciones: { notificar?: boolean } = {}
): Promise<void> {
  const db = getDb();
  const updated = await db
    .update(schema.conversation)
    .set({ handoffAt: new Date(), handoffReason: reason, updatedAt: new Date() })
    .where(
      scoped(
        schema.conversation.organizationId,
        organizationId,
        eq(schema.conversation.id, conversationId)
      )
    )
    .returning();
  if (!updated[0]) return;
  publish(organizationId, {
    type: "conversation.updated",
    data: {
      conversation: { id: conversationId, handoffReason: reason },
    },
  });
  if (opciones.notificar !== false) await notifyHandoff(organizationId, conversationId, reason);
}

async function moveLeadToStage(
  organizationId: string,
  contactId: string,
  stageId: string
): Promise<void> {
  const db = getDb();
  const rows = await db
    .select({ id: schema.lead.id })
    .from(schema.lead)
    .where(
      scoped(
        schema.lead.organizationId,
        organizationId,
        eq(schema.lead.contactId, contactId)
      )
    )
    .limit(1);
  const leadId = rows[0]?.id;
  if (!leadId) return;

  // Por la puerta única: el agente mueve tarjetas igual que el dueño, y su
  // movimiento tiene que quedar en la bitácora o el embudo mentirá sobre
  // quién hizo avanzar cada lead.
  await moveLeadThroughHistory({
    organizationId,
    leadId,
    toStageId: stageId,
    source: "bot",
    extra: { lastActivityAt: new Date() },
    // El agente no clasifica pérdidas: si su etapa destino resultara ser la
    // perdida, la puerta lo rechaza y el lead se queda donde está — mejor eso
    // que un motivo inventado.
  });
}

async function appendLeadNote(
  organizationId: string,
  contactId: string,
  note: string
): Promise<void> {
  const db = getDb();
  const rows = await db
    .select({ id: schema.contact.id, notes: schema.contact.notes })
    .from(schema.contact)
    .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, contactId)))
    .limit(1);
  const contact = rows[0];
  if (!contact) return;
  // Mejora 2 — Sin repetir la misma nota y con tope de notas `[IA]` (las de las personas no se tocan).
  const notes = appendAiNote(contact.notes, note);
  if (notes === null) return;
  await db
    .update(schema.contact)
    .set({ notes, updatedAt: new Date() })
    .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, contact.id)));
}
