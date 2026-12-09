import { WA_BUTTONS_MAX, WA_BUTTON_ID_MAX, WA_BUTTON_LABEL_MAX } from "@/lib/whatsapp-buttons";

/**
 * Lógica pura del editor de botones de WhatsApp (diálogo del paso y tarjeta del lienzo): sugerencias de intención,
 * validación en vivo y resumen compacto. Sin React ni red, para poder probarla sola.
 */

/**
 * Intenciones sugeridas: su `id` es el que `wait_reply` reconoce (ver `intentFromButtonId`), así que el usuario no
 * tiene que memorizarlos. El rótulo es solo la sugerencia inicial.
 */
export const BUTTON_PRESETS = [
  { id: "confirmed", label: "Confirmar", name: "Confirmar" },
  { id: "declined", label: "Rechazar", name: "Rechazar" },
  { id: "reschedule", label: "Reagendar", name: "Reagendar" },
  { id: "other", label: "Otro", name: "Otro" },
] as const;

export const CUSTOM_PRESET = "custom";

export type ButtonDraft = { id: string; label: string };
export type ButtonDraftErrors = { id?: string; label?: string };

/** La sugerencia a la que corresponde un id, o `custom` si es uno propio (o está vacío). */
export function presetOf(id: string): string {
  const key = id.trim().toLowerCase();
  return BUTTON_PRESETS.some((p) => p.id === key) ? key : CUSTOM_PRESET;
}

/** Lee los botones guardados en la configuración de un paso, ignorando lo que no tenga la forma esperada. */
export function buttonsFromConfig(value: unknown): ButtonDraft[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((b): b is Record<string, unknown> => !!b && typeof b === "object")
    .map((b) => ({ id: typeof b.id === "string" ? b.id : "", label: typeof b.label === "string" ? b.label : "" }))
    .slice(0, WA_BUTTONS_MAX);
}

/** Un botón nuevo: la primera intención sugerida que aún no se usa, o uno propio si ya se usaron todas. */
export function nextButtonDraft(existing: readonly ButtonDraft[]): ButtonDraft {
  const used = new Set(existing.map((b) => b.id.trim().toLowerCase()));
  const free = BUTTON_PRESETS.find((p) => !used.has(p.id));
  return free ? { id: free.id, label: free.label } : { id: "", label: "" };
}

/** Cambia la intención de un botón; el rótulo se actualiza solo si estaba vacío o era el de la sugerencia anterior. */
export function applyPreset(draft: ButtonDraft, preset: string): ButtonDraft {
  const prev = BUTTON_PRESETS.find((p) => p.id === draft.id.trim().toLowerCase());
  const next = BUTTON_PRESETS.find((p) => p.id === preset);
  if (!next) return { ...draft, id: presetOf(draft.id) === CUSTOM_PRESET ? draft.id : "" };
  const keepLabel = draft.label.trim() && draft.label.trim() !== prev?.label;
  return { id: next.id, label: keepLabel ? draft.label : next.label };
}

/** Errores en vivo por botón: vacíos, demasiado largos y duplicados (ids sin distinguir mayúsculas, textos igual). */
export function validateButtonDrafts(drafts: readonly ButtonDraft[]): ButtonDraftErrors[] {
  const ids = new Map<string, number>();
  const labels = new Map<string, number>();
  for (const d of drafts) {
    const id = d.id.trim().toLowerCase();
    const label = d.label.trim().toLowerCase();
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1);
    if (label) labels.set(label, (labels.get(label) ?? 0) + 1);
  }
  return drafts.map((d) => {
    const out: ButtonDraftErrors = {};
    const id = d.id.trim();
    const label = d.label.trim();
    if (!label) out.label = "Escribe el texto del botón";
    else if (label.length > WA_BUTTON_LABEL_MAX) out.label = `Máximo ${WA_BUTTON_LABEL_MAX} caracteres`;
    else if ((labels.get(label.toLowerCase()) ?? 0) > 1) out.label = "Hay dos botones con el mismo texto";
    if (!id) out.id = "Elige una intención o escribe un identificador";
    else if (id.length > WA_BUTTON_ID_MAX) out.id = `Máximo ${WA_BUTTON_ID_MAX} caracteres`;
    else if ((ids.get(id.toLowerCase()) ?? 0) > 1) out.id = "Hay dos botones con el mismo identificador";
    return out;
  });
}

/** Los rótulos de los botones configurados, para el resumen del paso y las pastillas del lienzo. */
export function buttonLabels(config: unknown): string[] {
  const raw = (config as { buttons?: unknown } | null)?.buttons;
  return buttonsFromConfig(raw)
    .map((b) => b.label.trim())
    .filter(Boolean);
}

/** «Botones: Confirmar · Reagendar» o null si el mensaje no lleva. */
export function summarizeButtons(config: unknown): string | null {
  const labels = buttonLabels(config);
  return labels.length ? `Botones: ${labels.join(" · ")}` : null;
}

/**
 * Lo que la burbuja de la bandeja muestra de un mensaje interactivo (`media_asset.payload` = `{ body, buttons }`).
 * Tolerante: un payload dañado o viejo nunca revienta el hilo; sin cuerpo cae al texto del mensaje.
 */
export function interactiveView(payload: unknown, fallbackBody?: string | null): { body: string; labels: string[] } {
  const p = (payload && typeof payload === "object" ? payload : {}) as { body?: unknown };
  const body = typeof p.body === "string" && p.body.trim() ? p.body : (fallbackBody ?? "");
  return { body, labels: buttonLabels(payload) };
}
