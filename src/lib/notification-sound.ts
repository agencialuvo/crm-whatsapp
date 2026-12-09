/**
 * Sonido de las notificaciones nuevas. Se sintetiza con Web Audio (dos notas cortas): sin archivos que servir ni
 * licencias. La preferencia se guarda en ESTE navegador (`localStorage`): cada persona y cada equipo decide por sí
 * mismo, y no hace falta tocar la base. Por defecto está encendido.
 */
const KEY = "vocero:notification-sound";
const CHANGE = "vocero:notification-sound-change";
/** Dos avisos seguidos (la campanita y otra pantalla escuchan el mismo evento) suenan una sola vez. */
const MIN_GAP_MS = 1500;

export function isNotificationSoundEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function setNotificationSoundEnabled(on: boolean): void {
  try {
    window.localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    /* sin almacenamiento: la preferencia vale solo mientras la pantalla siga abierta */
  }
  window.dispatchEvent(new Event(CHANGE));
}

/** Escucha los cambios de la preferencia (de esta pestaña o de otra). Devuelve cómo dejar de escuchar. */
export function onNotificationSoundChange(fn: () => void): () => void {
  const storage = (e: StorageEvent) => {
    if (e.key === KEY) fn();
  };
  window.addEventListener(CHANGE, fn);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(CHANGE, fn);
    window.removeEventListener("storage", storage);
  };
}

let ctx: AudioContext | null = null;
let lastPlayed = 0;

/** Suena si la preferencia está encendida. Nunca lanza: el navegador puede bloquear el audio hasta que haya un clic. */
export function playNotificationSound(force = false): void {
  if (typeof window === "undefined") return;
  if (!force && !isNotificationSoundEnabled()) return;
  const now = Date.now();
  if (!force && now - lastPlayed < MIN_GAP_MS) return;
  try {
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    ctx ??= new Ctor();
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    // Sin interacción previa el navegador deja el contexto suspendido: no se fuerza ni se avisa.
    if (ctx.state !== "running" && ctx.state !== "suspended") return;
    lastPlayed = now;
    const t0 = ctx.currentTime;
    for (const [i, freq] of [880, 1318.5].entries()) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = t0 + i * 0.14;
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.32);
    }
  } catch {
    /* el sonido es un extra: nunca rompe la pantalla */
  }
}
