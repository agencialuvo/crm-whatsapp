import { crearMedio } from "@/server/medios/store";

/**
 * Copia en la biblioteca de Medios un archivo de marca (logo o favicon) subido desde el equipo, para que toda imagen que
 * entra al sistema se vea en Medios. Es un EXTRA: el logo y el favicon se sirven de su propio archivo, así que un fallo
 * aquí (formato que la biblioteca no admite, como ICO, o un hipo del almacenamiento) nunca tumba la subida de la marca.
 * Quien elige una imagen DE la galería no pasa por aquí (ya está en Medios).
 */
export async function espejarEnMedios(input: {
  organizationId: string;
  userId: string;
  data: Uint8Array;
  nombre: string;
}): Promise<boolean> {
  try {
    await crearMedio({
      organizationId: input.organizationId,
      userId: input.userId,
      data: Buffer.from(input.data),
      nombre: input.nombre,
      source: "upload",
      soloTipo: "image",
      permitirSvg: true,
    });
    return true;
  } catch {
    return false;
  }
}

/** ¿La subida viene de elegir un medio de la galería? (el cliente lo avisa con esta cabecera). */
export const desdeGaleria = (req: Request): boolean => req.headers.get("x-origen") === "galeria";
