import { statfs } from "node:fs/promises";
import { getEnv } from "@/lib/env";

/**
 * Paso 6 — Vigilancia del espacio del volumen de adjuntos (`MEDIA_DIR`, el disco `/data` de 1 GB en Render).
 *
 * SOLO MIDE Y AVISA: no borra nada. Los adjuntos de una conversación son historial útil (y Meta los elimina de sus
 * servidores a los ~30 días, así que el único original es el que se guardó aquí). La salida segura cuando el disco se
 * llena es mover el binario a Cloudflare R2 (`R2_STORAGE`, ver docs/almacenamiento-r2.md) o ampliar el volumen, no
 * expirar historial. Un disco lleno hace que las descargas nuevas pasen a `failed` sin ruido.
 */

export type NivelEspacio = "ok" | "atencion" | "critico";

export const ESPACIO_ATENCION_PCT = 80;
export const ESPACIO_CRITICO_PCT = 90;

export type EstadoEspacio = {
  totalBytes: number;
  libreBytes: number;
  usadoPct: number;
  nivel: NivelEspacio;
};

/** Pura: el nivel según el porcentaje usado. */
export function nivelDeEspacio(usadoPct: number): NivelEspacio {
  if (usadoPct >= ESPACIO_CRITICO_PCT) return "critico";
  if (usadoPct >= ESPACIO_ATENCION_PCT) return "atencion";
  return "ok";
}

/** Pura: el estado a partir de lo que informa el sistema de archivos. `null` si no hay datos utilizables. */
export function estadoDeEspacio(totalBytes: number, libreBytes: number): EstadoEspacio | null {
  if (!Number.isFinite(totalBytes) || !Number.isFinite(libreBytes) || totalBytes <= 0) return null;
  const libre = Math.min(Math.max(libreBytes, 0), totalBytes);
  const usadoPct = Math.round(((totalBytes - libre) / totalBytes) * 1000) / 10;
  return { totalBytes, libreBytes: libre, usadoPct, nivel: nivelDeEspacio(usadoPct) };
}

/** Lee el espacio del volumen donde vive `dir`. `null` si no se puede (carpeta aún inexistente, plataforma sin `statfs`). */
export async function medirEspacio(dir: string): Promise<EstadoEspacio | null> {
  try {
    const s = await statfs(dir);
    return estadoDeEspacio(Number(s.blocks) * Number(s.bsize), Number(s.bavail) * Number(s.bsize));
  } catch {
    return null;
  }
}

const g = globalThis as unknown as { __voceroEspacioNivel?: NivelEspacio };

/**
 * Avisa en el registro cuando el volumen pasa a «atención» o «crítico» (una vez por cambio de nivel y por proceso: no
 * llena el log cada hora). Nunca lanza.
 */
export async function avisarEspacioDeMedios(): Promise<EstadoEspacio | null> {
  try {
    const estado = await medirEspacio(getEnv().MEDIA_DIR);
    if (!estado) return null;
    const antes = g.__voceroEspacioNivel ?? "ok";
    if (estado.nivel !== antes) {
      g.__voceroEspacioNivel = estado.nivel;
      const mb = (n: number) => Math.round(n / 1_048_576);
      if (estado.nivel === "ok") {
        console.log(`[medios] el volumen volvió a tener espacio (${estado.usadoPct}% usado)`);
      } else {
        console.warn(
          `[medios] el volumen de adjuntos está al ${estado.usadoPct}% (${mb(estado.libreBytes)} MB libres de ${mb(estado.totalBytes)} MB). ` +
            `Al llenarse, los adjuntos nuevos no se podrán guardar. Opciones: activar R2_STORAGE (docs/almacenamiento-r2.md) o ampliar el disco.`
        );
      }
    }
    return estado;
  } catch (err) {
    console.error("[medios] no se pudo medir el espacio:", err instanceof Error ? err.message : err);
    return null;
  }
}
