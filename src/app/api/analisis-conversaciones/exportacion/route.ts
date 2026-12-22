import { z } from "zod";
import { apiError, withAuth } from "@/lib/api";
import { EXPORTACION_LIMITES } from "@/lib/conversation-analysis/exportacion";
import { completarParametros, parametrosAnalisisSchema } from "@/lib/conversation-analysis/parametros";
import { businessTimezone } from "@/server/analytics/period";
import { ExportacionError, leerExportaciones, type ArchivoSubido } from "@/server/conversation-analysis/exportacion";
import { fuenteExportacion } from "@/server/conversation-analysis/fuente-exportacion";
import { puertaAnalisis } from "@/server/conversation-analysis/guard";
import {
  AnalisisConflictError,
  AnalisisLimitError,
  estimarAnalisis,
  IaNoConfiguradaError,
  iniciarAnalisis,
} from "@/server/conversation-analysis/runner";

export const dynamic = "force-dynamic";

/**
 * Analizar chats EXPORTADOS de WhatsApp (.txt / .zip), sin guardarlos: la subida se lee en memoria, vive lo que dura
 * la corrida y no se escribe en ninguna parte. `multipart/form-data`:
 *   - `archivos` (uno o varios .txt/.zip) · `equipo` (cómo se llama el negocio en el chat; opcional si el archivo
 *     trae el contacto en su nombre) · `excluir` (JSON: nombres de chats a dejar fuera) · `parametros` (JSON, los
 *     mismos del Paso 2) · `modo`: `estimar` (no llama al modelo) o `analizar` (exige `confirmar=true`).
 */
const MAX_CAMPO = 4000;
const modoSchema = z.enum(["estimar", "analizar"]);

function leerJson(campo: FormDataEntryValue | null): { ok: true; valor: unknown } | { ok: false } {
  if (campo === null || campo === "") return { ok: true, valor: undefined };
  if (typeof campo !== "string" || campo.length > MAX_CAMPO) return { ok: false };
  try {
    return { ok: true, valor: JSON.parse(campo) };
  } catch {
    return { ok: false };
  }
}

export const POST = withAuth(async (session, req: Request) => {
  const cerrada = puertaAnalisis(session);
  if (cerrada) return cerrada;

  // Se rechaza ANTES de leer el cuerpo si ya anuncia más de lo permitido (con holgura por el formato multipart).
  const largo = Number(req.headers.get("content-length") ?? 0);
  if (largo > EXPORTACION_LIMITES.maxBytesTotal + 1024 * 1024) {
    return apiError(413, "subida_demasiado_grande", "La subida pesa demasiado; exporta los chats SIN multimedia");
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return apiError(422, "invalid_body", "El cuerpo debe ser multipart/form-data");
  }

  const modo = modoSchema.safeParse(form.get("modo") ?? "estimar");
  if (!modo.success) return apiError(422, "invalid_body", "modo debe ser estimar o analizar");
  if (modo.data === "analizar" && form.get("confirmar") !== "true") {
    return apiError(422, "confirmacion_requerida", "Confirma el aviso de privacidad para lanzar el análisis");
  }

  const crudos = leerJson(form.get("parametros"));
  if (!crudos.ok) return apiError(422, "parametros_invalidos", "parametros: JSON inválido");
  const parametros = parametrosAnalisisSchema.safeParse(crudos.valor ?? {});
  if (!parametros.success) {
    return apiError(422, "parametros_invalidos", parametros.error.issues.map((i) => i.message).join("; "));
  }
  const excluirCrudo = leerJson(form.get("excluir"));
  const excluir = excluirCrudo.ok ? z.array(z.string().max(200)).max(200).safeParse(excluirCrudo.valor ?? []) : null;
  if (!excluir || !excluir.success) return apiError(422, "invalid_body", "excluir: lista de nombres inválida");
  const equipoCampo = form.get("equipo");
  const equipo = typeof equipoCampo === "string" ? equipoCampo.trim().slice(0, 120) : "";

  const archivos: ArchivoSubido[] = [];
  for (const f of form.getAll("archivos")) {
    if (typeof f === "string") continue;
    if (f.size > EXPORTACION_LIMITES.maxBytesZip) {
      return apiError(413, "archivo_demasiado_grande", `«${f.name.slice(0, 80)}» pesa demasiado; exporta SIN multimedia`);
    }
    archivos.push({ nombre: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  }

  try {
    const lectura = leerExportaciones(archivos, { equipoNombre: equipo || null });
    const fuente = await fuenteExportacion(session.organizationId, lectura, {
      zonaHoraria: await businessTimezone(session.organizationId),
      excluir: excluir.data,
    });
    const params = completarParametros(parametros.data);
    const resumen = {
      archivosLeidos: lectura.archivosLeidos,
      chatsLeidos: lectura.chats.length,
      omitidosPorTope: lectura.omitidosPorTope,
      // Solo el archivo y el motivo: quien sube sabe cuál es; nada de esto se guarda.
      rechazos: lectura.rechazos,
    };
    if (modo.data === "estimar") {
      return Response.json({ ...(await estimarAnalisis(session.organizationId, new Date(), params, fuente)), exportacion: resumen });
    }
    const id = await iniciarAnalisis(session.organizationId, session.userId, params, fuente);
    return Response.json({ id, exportacion: resumen }, { status: 202 });
  } catch (err) {
    if (err instanceof ExportacionError) {
      return apiError(err.code === "subida_demasiado_grande" ? 413 : 422, err.code, err.message);
    }
    if (err instanceof IaNoConfiguradaError) {
      return apiError(409, "ia_no_configurada", "Configura tu proveedor de IA en Ajustes → IA para analizar conversaciones");
    }
    if (err instanceof AnalisisConflictError) return apiError(409, "en_curso", "Ya hay un análisis en curso");
    if (err instanceof AnalisisLimitError) return apiError(429, "limite_diario", err.message);
    throw err;
  }
});
