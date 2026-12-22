import { and, count, eq, gte, lt } from "drizzle-orm";
import type { z } from "zod";
import { chatJson } from "@/lib/ai";
import { estadoIaDe } from "@/lib/ai/provider";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { anonimizarTexto } from "@/lib/conversation-analysis/anonimizar";
import { aplanar, compactarHilo } from "@/lib/conversation-analysis/compactar";
import {
  ANALISIS_CONCURRENCIA,
  ANALISIS_MAX_CORRIDAS_POR_DIA,
  ANALISIS_MAX_TOKENS_INFORME,
  ANALISIS_MAX_TOKENS_MAPA,
  ANALISIS_MIN_CONVERSACIONES,
  ANALISIS_RETENCION_DIAS,
  ANALISIS_TIMEOUT_MS,
} from "@/lib/conversation-analysis/config";
import { agregarMapas, type Analizada } from "@/lib/conversation-analysis/agregar";
import {
  InformeModelo,
  MapaConversacion,
  normalizarPropuestas,
  payloadDePropuesta,
  type InformeModeloType,
  type MapaConversacionType,
} from "@/lib/conversation-analysis/esquemas";
import { elegirMuestra } from "@/lib/conversation-analysis/muestreo";
import {
  ANALISIS_TOPE_TOKENS_ENTRADA,
  ANALISIS_TOPE_TOKENS_SALIDA,
  estimarTokens,
  OPCIONES_CHATS,
  OPCIONES_MENSAJES,
  PARAMETROS_DEFECTO,
  parametrosDeCorrida,
  VENTANA_MAX_DIAS,
  VENTANA_MIN_DIAS,
  type ParametrosAnalisis,
} from "@/lib/conversation-analysis/parametros";
import { promptInforme, promptMapa } from "@/lib/conversation-analysis/prompts";
import { fuenteBase, type FuenteChats, type TipoFuente } from "./fuentes";
import { cargarConfigActual } from "./seleccion";

/**
 * 049 — El análisis de conversaciones reales, en segundo plano e in-process (como el Laboratorio):
 *
 *   crearCorrida → (fire-and-forget) ejecutarAnalisis:
 *     1. SQL sin modelo: candidatas → muestra estratificada y determinista (≤ 40).
 *     2. MAPA: una llamada barata por conversación (hilo anonimizado y recortado), en paralelo de 3.
 *     3. El CÓDIGO agrega (conteos, fricciones, estilo, cierre).
 *     4. INFORME: una llamada con el agregado (nunca los chats) + la configuración actual → propuestas BORRADOR.
 *
 * Reglas: una organización por corrida (todo por `scoped()`); una corrida activa por organización (índice parcial) y
 * 3 por día; nunca se guarda texto de chats, solo agregados y el informe; se mide bajo `ai_analysis` y no se cobra;
 * un fallo del proveedor en una conversación la omite, no tumba la corrida; las corridas caducan a los 90 días.
 * Una corrida interrumpida (reinicio del proceso) se marca `interrumpida` al siguiente uso: se lanza otra.
 */

export class AnalisisConflictError extends Error {}
export class AnalisisLimitError extends Error {
  constructor(readonly limite: number) {
    super(`Ya hiciste ${limite} análisis en las últimas 24 horas`);
  }
}
export class IaNoConfiguradaError extends Error {}

/** Una corrida «running» más vieja que esto se da por perdida (el timeout de la ejecución es menor). */
const RUN_STALE_MS = ANALISIS_TIMEOUT_MS + 5 * 60_000;

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** Borra las corridas caducadas y marca como interrumpidas las que quedaron «running» sin terminar. */
export async function limpiarCorridas(organizationId: string, ahora: Date = new Date()): Promise<void> {
  const db = getDb();
  const r = schema.conversationAnalysisRun;
  await db.delete(r).where(scoped(r.organizationId, organizationId, lt(r.expiresAt, ahora)));
  await db
    .update(r)
    .set({ status: "failed", error: "interrumpida", finishedAt: ahora })
    .where(scoped(r.organizationId, organizationId, eq(r.status, "running"), lt(r.startedAt, new Date(ahora.getTime() - RUN_STALE_MS))));
}

/**
 * La muestra de una corrida: candidatas SIN las de números ignorados, y de ellas las elegidas con estos parámetros. La
 * usan la estimación Y la corrida real, así que lo que se estima es lo que se corre (salvo la semilla del sorteo).
 */
async function armarMuestra(fuente: FuenteChats, ahora: Date, params: ParametrosAnalisis, semilla: string) {
  const { candidatas, excluidasIgnoradas, detalle } = await fuente.listar(ahora, params);
  const muestra = elegirMuestra(candidatas, { semilla, ahora, max: params.chats, estratos: params.estratos });
  return { muestra, excluidasIgnoradas, detalle };
}

/** Lo que se va a analizar, sin llamar al modelo: la estimación que se muestra antes de confirmar. */
export async function estimarAnalisis(
  organizationId: string,
  ahora: Date = new Date(),
  params: ParametrosAnalisis = PARAMETROS_DEFECTO,
  fuente: FuenteChats = fuenteBase(organizationId)
) {
  const { muestra: m, excluidasIgnoradas, detalle } = await armarMuestra(fuente, ahora, params, "estimacion");
  const n = m.elegidas.length;
  return {
    fuente: fuente.tipo,
    ...(detalle ? { detalleFuente: detalle } : {}),
    excluidasIgnoradas,
    parametros: params,
    opciones: {
      chats: [...OPCIONES_CHATS],
      mensajesPorChat: [...OPCIONES_MENSAJES],
      ventanaDias: { min: VENTANA_MIN_DIAS, max: VENTANA_MAX_DIAS },
    },
    ventanaDias: params.ventanaDias,
    maxConversaciones: params.chats,
    mensajesPorChat: params.mensajesPorChat,
    minConversaciones: ANALISIS_MIN_CONVERSACIONES,
    disponibles: m.disponibles,
    seleccionadas: n,
    porEstrato: m.porEstrato,
    suficiente: n >= ANALISIS_MIN_CONVERSACIONES,
    // Orden de magnitud, para que se sepa que no es gratis; nunca pasa de los topes de la corrida.
    tokensEstimados: estimarTokens(n, params.mensajesPorChat),
    topeTokens: { entrada: ANALISIS_TOPE_TOKENS_ENTRADA, salida: ANALISIS_TOPE_TOKENS_SALIDA },
  };
}

/** Crea la corrida (valida IA, cupo diario y concurrencia). No ejecuta nada. */
export async function crearCorrida(
  organizationId: string,
  startedBy: string | null,
  ahora: Date = new Date(),
  params: ParametrosAnalisis = PARAMETROS_DEFECTO,
  fuenteTipo: TipoFuente = "base"
): Promise<string> {
  const db = getDb();
  const r = schema.conversationAnalysisRun;
  await limpiarCorridas(organizationId, ahora);

  const estado = await estadoIaDe(organizationId).catch(() => null);
  if (!estado || !estado.activa) throw new IaNoConfiguradaError("Sin proveedor de IA activo");

  const [fila] = await db
    .select({ n: count() })
    .from(r)
    .where(scoped(r.organizationId, organizationId, gte(r.startedAt, new Date(ahora.getTime() - 86_400_000))));
  if ((fila?.n ?? 0) >= ANALISIS_MAX_CORRIDAS_POR_DIA) throw new AnalisisLimitError(ANALISIS_MAX_CORRIDAS_POR_DIA);

  const id = newId("conversationAnalysisRun");
  try {
    await db.insert(r).values({
      id,
      organizationId,
      status: "running",
      startedBy,
      params: { ...params, fuente: fuenteTipo, semilla: id },
      startedAt: ahora,
      expiresAt: new Date(ahora.getTime() + ANALISIS_RETENCION_DIAS * 86_400_000),
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AnalisisConflictError("Ya hay un análisis en curso");
    throw err;
  }
  return id;
}

/** Crea la corrida y la lanza en segundo plano. */
export async function iniciarAnalisis(
  organizationId: string,
  startedBy: string | null,
  params: ParametrosAnalisis = PARAMETROS_DEFECTO,
  fuente: FuenteChats = fuenteBase(organizationId)
): Promise<string> {
  const id = await crearCorrida(organizationId, startedBy, new Date(), params, fuente.tipo);
  void ejecutarAnalisis(id, organizationId, fuente).catch((err) => console.error("[analisis] corrida falló:", err));
  return id;
}

async function fallar(runId: string, organizationId: string, codigo: string): Promise<void> {
  const r = schema.conversationAnalysisRun;
  await getDb()
    .update(r)
    .set({ status: "failed", error: codigo, finishedAt: new Date() })
    .where(scoped(r.organizationId, organizationId, eq(r.id, runId), eq(r.status, "running")));
}

/** Corre toda la corrida con tope de tiempo. Nunca lanza: un fallo deja la corrida en `failed` con un código. */
export async function ejecutarAnalisis(
  runId: string,
  organizationId: string,
  fuente: FuenteChats = fuenteBase(organizationId)
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ANALISIS_TIMEOUT_MS);
  });
  try {
    await Promise.race([correr(runId, organizationId, fuente), timeout]);
  } catch (err) {
    // Sin texto de chats en el log: solo qué pasó.
    console.error(`[analisis] ${runId}:`, err instanceof Error ? err.message : "error");
    await fallar(runId, organizationId, err instanceof Error && err.message === "timeout" ? "tiempo_agotado" : "error_interno").catch(() => {});
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Corre `tareas` con a lo sumo `n` en vuelo. */
async function conPool<T>(items: T[], n: number, fn: (x: T) => Promise<void>, parar: () => boolean): Promise<void> {
  let i = 0;
  const trabajadores = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (!parar()) {
      const idx = i++;
      if (idx >= items.length) return;
      await fn(items[idx]!);
    }
  });
  await Promise.all(trabajadores);
}

const limpiarTexto = (s: string): string => aplanar(anonimizarTexto(s));

function informeLimpio(m: InformeModeloType | null) {
  return {
    estilo: {
      resumen: limpiarTexto(m?.estilo.resumen ?? ""),
      tratamiento: limpiarTexto(m?.estilo.tratamiento ?? ""),
      frasesTipo: (m?.estilo.frasesTipo ?? []).map(limpiarTexto).filter(Boolean),
    },
    cierre: {
      resumen: limpiarTexto(m?.cierre.resumen ?? ""),
      patron: (m?.cierre.patron ?? []).map(limpiarTexto).filter(Boolean),
      diferenciasConIa: (m?.cierre.diferenciasConIa ?? []).map(limpiarTexto).filter(Boolean),
    },
  };
}

async function correr(runId: string, organizationId: string, fuente: FuenteChats): Promise<void> {
  const db = getDb();
  const r = schema.conversationAnalysisRun;
  const vigente = and(eq(r.id, runId), eq(r.status, "running"));
  const ahora = new Date();

  // 1. Muestra (solo SQL).
  // Los parámetros salen de la corrida guardada (los mismos que se estimaron); lo viejo o inválido cae a los defectos.
  const [fila] = await db.select({ params: r.params }).from(r).where(scoped(r.organizationId, organizationId, eq(r.id, runId))).limit(1);
  const params = parametrosDeCorrida(fila?.params);
  // Una corrida de exportación solo se puede correr con SU fuente en memoria: nunca se cae a la base en silencio.
  const tipoGuardado = (fila?.params as { fuente?: string } | null)?.fuente ?? "base";
  if (tipoGuardado !== fuente.tipo) return fallar(runId, organizationId, "fuente_no_disponible");
  const { muestra, excluidasIgnoradas, detalle } = await armarMuestra(fuente, ahora, params, runId);
  const disponibles = muestra.disponibles;
  await db
    .update(r)
    .set({
      candidates: Object.values(disponibles).reduce((a, b) => a + b, 0),
      selected: muestra.elegidas.length,
      strata: { disponibles, porEstrato: muestra.porEstrato, excluidasIgnoradas, fuente: fuente.tipo, ...(detalle ? { detalleFuente: detalle } : {}) },
    })
    .where(scoped(r.organizationId, organizationId, vigente));
  if (muestra.elegidas.length < ANALISIS_MIN_CONVERSACIONES) return fallar(runId, organizationId, "pocas_conversaciones");

  // 2. Mapa: una llamada por conversación.
  const analizadas: Analizada[] = [];
  let omitidas = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let sinIa = false;
  const progreso = async (): Promise<void> => {
    await db
      .update(r)
      .set({ analyzed: analizadas.length, skipped: omitidas, tokensIn, tokensOut })
      .where(scoped(r.organizationId, organizationId, vigente))
      .catch(() => {});
  };

  await conPool(
    muestra.elegidas,
    ANALISIS_CONCURRENCIA,
    async (e) => {
      const datos = await fuente.cargar(e.id, params.mensajesPorChat);
      const hilo = datos ? compactarHilo(datos.mensajes, { nombres: datos.nombres }) : null;
      if (!hilo || hilo.mensajes < 2) {
        omitidas++;
        await progreso();
        return;
      }
      const { system, user } = promptMapa({ estrato: e.estrato, hilo: hilo.texto });
      const res = await chatJson(
        MapaConversacion as unknown as z.ZodType<MapaConversacionType>,
        [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        {
          judge: true,
          organizationId,
          maxTokens: ANALISIS_MAX_TOKENS_MAPA,
          usage: { service: "ai_analysis", refType: "conversation_analysis", refId: runId },
        }
      );
      tokensIn += res.meta?.tokensIn ?? 0;
      tokensOut += res.meta?.tokensOut ?? 0;
      if (res.ok) analizadas.push({ estrato: e.estrato, mapa: res.data });
      else {
        omitidas++;
        if (res.error === "not_configured") sinIa = true;
      }
      await progreso();
    },
    () => sinIa
  );
  if (sinIa) return fallar(runId, organizationId, "ia_no_configurada");
  if (analizadas.length < ANALISIS_MIN_CONVERSACIONES) return fallar(runId, organizationId, "pocas_conversaciones");

  // 3. Agregado (código) y 4. informe (una llamada, sin chats).
  const agregado = agregarMapas(analizadas);
  const config = await cargarConfigActual(organizationId);
  const { system, user } = promptInforme({ agregado, config });
  const informe = await chatJson(
    InformeModelo as unknown as z.ZodType<InformeModeloType>,
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    {
      judge: true,
      organizationId,
      maxTokens: ANALISIS_MAX_TOKENS_INFORME,
      usage: { service: "ai_analysis", refType: "conversation_analysis", refId: runId },
    }
  );
  tokensIn += informe.meta?.tokensIn ?? 0;
  tokensOut += informe.meta?.tokensOut ?? 0;

  const modelo = informe.ok ? informe.data : null;
  const propuestas = modelo ? normalizarPropuestas(modelo.propuestas, analizadas.length, { instrucciones: config.instrucciones }) : [];
  const reporte = { agregado, ...informeLimpio(modelo), redaccionFallida: !modelo };

  await db.transaction(async (tx) => {
    const done = await tx
      .update(r)
      .set({
        status: "done",
        analyzed: analizadas.length,
        skipped: omitidas,
        tokensIn,
        tokensOut,
        report: reporte,
        finishedAt: new Date(),
      })
      .where(scoped(r.organizationId, organizationId, vigente))
      .returning({ id: r.id });
    // Si la corrida se borró o se dio por perdida mientras corría, no se escribe nada.
    if (!done[0] || propuestas.length === 0) return;
    await tx.insert(schema.conversationAnalysisProposal).values(
      propuestas.map((p) => ({
        id: newId("conversationAnalysisProposal"),
        organizationId,
        runId,
        kind: p.tipo,
        title: p.titulo,
        reason: p.motivo,
        evidenceCount: p.conversaciones,
        payload: payloadDePropuesta(p),
      }))
    );
  });
}
