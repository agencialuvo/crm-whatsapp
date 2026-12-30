import { z } from "zod";
import { parseBody, withAuth } from "@/lib/api";
import { SERVICE_CATEGORY_MAX } from "@/lib/salon/schemas";
import { createCategory, deleteCategory, listCategories, renameCategory } from "@/server/business/categories";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

/**
 * Módulo SALON — administrar las categorías de servicio (listar, crear, renombrar/unir, eliminar). Solo dueño o
 * administrador. El color de una categoría ya existente se cambia con `PUT /api/negocio/categorias-color`.
 */
const name = z.string().trim().min(1, "Escribe el nombre de la categoría").max(SERVICE_CATEGORY_MAX);
const createSchema = z.object({
  name,
  colorHex: z.string().trim().regex(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "Color no válido: usa #RRGGBB"),
  colorMode: z.enum(["auto", "solid", "soft"]).default("soft"),
});
const renameSchema = z.object({ name, newName: name });
const deleteSchema = z.object({ name });

async function guard(session: Parameters<typeof salonGate>[0]) {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  return moduleGate(session.organizationId, "salon");
}

export const GET = withAuth(async (session) => {
  const blocked = await guard(session);
  if (blocked) return blocked;
  return Response.json(await listCategories(session.organizationId));
});

export const POST = withAuth(async (session, req: Request) => {
  const blocked = await guard(session);
  if (blocked) return blocked;
  const body = await parseBody(req, createSchema);
  if (!body.ok) return body.response;
  try {
    await createCategory(session.organizationId, body.data);
    return Response.json(await listCategories(session.organizationId), { status: 201 });
  } catch (err) {
    return salonErrorResponse(err);
  }
});

export const PATCH = withAuth(async (session, req: Request) => {
  const blocked = await guard(session);
  if (blocked) return blocked;
  const body = await parseBody(req, renameSchema);
  if (!body.ok) return body.response;
  try {
    const result = await renameCategory(session.organizationId, body.data.name, body.data.newName);
    return Response.json({ ...result, ...(await listCategories(session.organizationId)) });
  } catch (err) {
    return salonErrorResponse(err);
  }
});

export const DELETE = withAuth(async (session, req: Request) => {
  const blocked = await guard(session);
  if (blocked) return blocked;
  const body = await parseBody(req, deleteSchema);
  if (!body.ok) return body.response;
  try {
    const result = await deleteCategory(session.organizationId, body.data.name);
    return Response.json({ ...result, ...(await listCategories(session.organizationId)) });
  } catch (err) {
    return salonErrorResponse(err);
  }
});
