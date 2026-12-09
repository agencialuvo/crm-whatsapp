/**
 * Límites de plan de las automatizaciones (PURO).
 *
 * `plan.features.maxActiveFlows` = cuántos flujos pueden estar ENCENDIDOS a la vez. Ausente, `-1` o un valor que no sea un entero
 * ≥ 0 = sin límite: ningún plan de hoy lo fija, así que nada cambia hasta que el operador de la plataforma lo decida. Solo
 * limita ENCENDER (crear o apagar un flujo no cuesta); lo ya encendido nunca se apaga solo, ni siquiera si el plan baja.
 */
export function activeFlowLimitOf(features: { maxActiveFlows?: unknown } | null | undefined): number | null {
  const v = features?.maxActiveFlows;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

/** ¿Cabe encender un flujo más? `activeNow` = los que ya están encendidos (sin contar el que se enciende). */
export function canActivateFlow(limit: number | null, activeNow: number): boolean {
  return limit === null || activeNow < limit;
}

export function flowLimitMessage(limit: number): string {
  return limit === 0
    ? "Tu plan no incluye automatizaciones activas. Cambia de plan para encender flujos."
    : `Tu plan permite ${limit} ${limit === 1 ? "automatización encendida" : "automatizaciones encendidas"} a la vez. Apaga otra o cambia de plan para encender esta.`;
}
