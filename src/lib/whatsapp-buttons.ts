import { z } from "zod";

/**
 * Botones de respuesta rápida de WhatsApp que acompañan a un mensaje.
 *
 * Módulo PURO: sin base de datos, sin red y sin depender de `send.ts`. Define el contrato, la validación y el
 * armado del payload `interactive` de la Cloud API. Los límites son los de WhatsApp para mensajes interactivos
 * de tipo `button` (se tratan como constantes para poder ajustarlos en un solo lugar).
 */

/** Máximo de botones de respuesta por mensaje. */
export const WA_BUTTONS_MAX = 3;
/** Máximo de caracteres de la etiqueta de un botón. */
export const WA_BUTTON_LABEL_MAX = 20;
/** Máximo de caracteres del `id` de un botón. */
export const WA_BUTTON_ID_MAX = 256;
/** Máximo de caracteres del cuerpo de un mensaje interactivo (menos que el texto libre de 4096). */
export const WA_BUTTON_BODY_MAX = 1024;

export const whatsappButtonSchema = z.object({
  /** Identificador que Meta devuelve en `button_reply.id` al tocarlo. Único dentro del mensaje. */
  id: z
    .string()
    .trim()
    .min(1, "El botón necesita un identificador")
    .max(WA_BUTTON_ID_MAX, `El identificador admite hasta ${WA_BUTTON_ID_MAX} caracteres`),
  /** Rótulo que ve el cliente. */
  label: z
    .string()
    .trim()
    .min(1, "El botón necesita un texto")
    .max(WA_BUTTON_LABEL_MAX, `El texto del botón admite hasta ${WA_BUTTON_LABEL_MAX} caracteres`),
});
export type WhatsappButton = z.infer<typeof whatsappButtonSchema>;

/** Lista de 1 a 3 botones con `id` únicos (sin distinguir mayúsculas) y etiquetas únicas. */
export const whatsappButtonsSchema = z
  .array(whatsappButtonSchema)
  .min(1, "Agrega al menos un botón")
  .max(WA_BUTTONS_MAX, `WhatsApp admite hasta ${WA_BUTTONS_MAX} botones por mensaje`)
  .superRefine((buttons, ctx) => {
    const ids = new Set<string>();
    const labels = new Set<string>();
    buttons.forEach((b, index) => {
      const id = b.id.trim();
      if (ids.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "id"],
          message: "Hay dos botones con el mismo identificador",
        });
      }
      ids.add(id);
      const label = b.label.trim().toLowerCase();
      if (labels.has(label)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "label"],
          message: "Hay dos botones con el mismo texto",
        });
      }
      labels.add(label);
    });
  });

/** Cuerpo del mensaje que lleva botones. */
export const whatsappButtonBodySchema = z
  .string()
  .trim()
  .min(1, "El mensaje con botones necesita texto")
  .max(WA_BUTTON_BODY_MAX, `Con botones el mensaje admite hasta ${WA_BUTTON_BODY_MAX} caracteres`);

/** Mensaje con botones: cuerpo + botones. */
export const whatsappButtonMessageSchema = z.object({
  body: whatsappButtonBodySchema,
  buttons: whatsappButtonsSchema,
});
export type WhatsappButtonMessage = z.infer<typeof whatsappButtonMessageSchema>;

/** Payload `interactive` de la Cloud API (la parte que va junto a `messaging_product` y el destinatario). */
export type WhatsappInteractivePayload = {
  type: "interactive";
  interactive: {
    type: "button";
    body: { text: string };
    action: {
      buttons: { type: "reply"; reply: { id: string; title: string } }[];
    };
  };
};

/**
 * Valida y arma el payload interactivo. Lanza `ZodError` si el mensaje no cumple los límites, así que quien
 * lo use debe haber validado antes (o capturar el error). Recorta espacios de cuerpo, ids y etiquetas.
 */
export function buildButtonsPayload(input: {
  body: string;
  buttons: readonly WhatsappButton[];
}): WhatsappInteractivePayload {
  const { body, buttons } = whatsappButtonMessageSchema.parse(input);
  return {
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: body },
      action: {
        buttons: buttons.map((b) => ({ type: "reply" as const, reply: { id: b.id, title: b.label } })),
      },
    },
  };
}

/** Variante sin excepciones: devuelve el primer motivo en español si el mensaje no es válido. */
export function checkButtonMessage(
  input: unknown
): { ok: true; value: WhatsappButtonMessage } | { ok: false; error: string } {
  const parsed = whatsappButtonMessageSchema.safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, error: parsed.error.issues[0]?.message ?? "El mensaje con botones no es válido" };
}
