/**
 * Prioridad entre las automatizaciones y el agente de IA. PURA (sin base ni reloj): sirve a cualquier rubro.
 *
 * El problema: un mensaje entrante puede disparar a la vez una automatización (por anuncio, lead nuevo, la respuesta a
 * un `wait_reply`…) y el turno del agente. El agente espera unos segundos (agrupado, 6 s por defecto) y la cola de
 * automatizaciones se revisa cada 10 s, así que el agente casi siempre hablaba primero y pisaba la estructura de
 * mensajes del flujo (o repetía lo que el flujo iba a decir).
 *
 * La regla: si hay tareas de automatización de ese contacto que tocan YA (o dentro de poco), el turno del agente se
 * pospone en pasos cortos hasta que salgan, con un tope duro: pasado el tope el agente actúa con normalidad, así una
 * cola atascada o un envío rechazado nunca lo dejan callado. Sin tareas aplicables, el agente no espera nada.
 */

/** Una tarea cuenta si toca dentro de esta ventana (los recordatorios de mañana no hacen esperar al agente). */
export const AUTOMATIZACION_VENTANA_MS = 60_000;
/** Una tarea vencida hace más que esto es una cola atascada, no «el flujo que acaba de arrancar»: no cuenta. */
export const AUTOMATIZACION_ATRASO_MAX_MS = 10 * 60_000;
/** Cada cuánto se vuelve a mirar mientras el flujo habla. */
export const AUTOMATIZACION_PASO_MS = 4_000;
/** Lo máximo que el agente espera en total por una automatización. */
export const AUTOMATIZACION_ESPERA_MAX_MS = 90_000;

export type TareaPendiente = {
  /** Cuándo toca ejecutarla. */
  scheduledFor: Date;
};

/** `retencion`: la espera es por un flujo con «el agente espera» (0117); no gasta el tope de 90 s de las tareas. */
export type DecisionEspera = { esperar: false } | { esperar: true; enMs: number; retencion?: true };

/** ¿Esta tarea es de «ahora»? Programada dentro de la ventana y no vencida desde hace una eternidad. */
export function tareaAplicable(tarea: TareaPendiente, now: Date): boolean {
  const t = tarea.scheduledFor.getTime();
  const ahora = now.getTime();
  return t <= ahora + AUTOMATIZACION_VENTANA_MS && t >= ahora - AUTOMATIZACION_ATRASO_MAX_MS;
}

/**
 * ¿El agente debe esperar? `esperado` es lo que ya esperó por esta conversación (ms). Con tareas aplicables y margen
 * antes del tope, espera un paso; si no, habla.
 */
export function decidirEsperaPorAutomatizacion(input: {
  pendientes: readonly TareaPendiente[];
  now: Date;
  esperado: number;
}): DecisionEspera {
  if (input.esperado >= AUTOMATIZACION_ESPERA_MAX_MS) return { esperar: false };
  if (!input.pendientes.some((t) => tareaAplicable(t, input.now))) return { esperar: false };
  const resto = AUTOMATIZACION_ESPERA_MAX_MS - input.esperado;
  return { esperar: true, enMs: Math.min(AUTOMATIZACION_PASO_MS, resto) };
}

/* ─── Retención por flujo (0117: «El agente espera a que este flujo termine») ─── */

/** Lo máximo que un flujo retiene al agente, contado desde que arrancó la ejecución. Pasado, el agente habla. */
export const RETENCION_MAX_MS = 10 * 60_000;
/** Cada cuánto se vuelve a mirar si el flujo ya terminó mientras retiene. */
export const RETENCION_PASO_MS = 5_000;

export type CorridaRetenedora = {
  /** Cuándo arrancó la ejecución (`automation_run.started_at`). */
  startedAt: Date;
};

/**
 * ¿Algún flujo con «el agente espera» sigue en marcha con este contacto? La consulta ya trae solo ejecuciones
 * `running`/`waiting` de flujos encendidos con la opción; aquí se aplica el tope: una ejecución más vieja que
 * `RETENCION_MAX_MS` (colgada o esperando una respuesta que no llega) deja de retener y el agente retoma solo.
 */
export function decidirRetencion(input: { corridas: readonly CorridaRetenedora[]; now: Date }): DecisionEspera {
  const ahora = input.now.getTime();
  const vigente = input.corridas.some((c) => {
    const edad = ahora - c.startedAt.getTime();
    return edad < RETENCION_MAX_MS;
  });
  return vigente ? { esperar: true, enMs: RETENCION_PASO_MS, retencion: true } : { esperar: false };
}
