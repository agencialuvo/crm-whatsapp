import { getDb } from "@/lib/db";
import { combo } from "@/lib/db/schema";
import { scoped } from "@/lib/db/tenant";
import { eq, isNotNull } from "drizzle-orm";
import { getBranding } from "@/server/branding";
import { buildComboTriggerInstruction, detectComboTrigger } from "@/server/ai/combo-trigger";

/**
 * El catálogo que ve el agente es el índice corto (`src/server/ai/catalog-index.ts`); aquí solo queda la detección
 * de la palabra clave de una oferta.
 *
 * La instrucción prioritaria de un turno cuando el mensaje del cliente trae la
 * palabra clave de un combo activo; `null` si no hay coincidencia. Solo lee los
 * combos con palabra clave y no falla el turno: quien llama decide qué hacer
 * con un error (el pipeline lo ignora y responde sin la instrucción).
 */
export async function getComboTriggerInstruction(
  organizationId: string,
  messageText: string | null | undefined
): Promise<string | null> {
  if (!messageText) return null;
  const db = getDb();
  const combos = await db
    .select({
      name: combo.name,
      description: combo.description,
      priceCents: combo.priceCents,
      keywordTrigger: combo.keywordTrigger,
    })
    .from(combo)
    .where(
      scoped(
        combo.organizationId,
        organizationId,
        eq(combo.active, true),
        isNotNull(combo.keywordTrigger)
      )
    );
  const hit = detectComboTrigger(messageText, combos);
  if (!hit) return null;
  const { currency } = await getBranding(organizationId);
  return buildComboTriggerInstruction(hit, currency);
}
