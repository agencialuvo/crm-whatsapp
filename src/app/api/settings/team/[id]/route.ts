import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { removeMember, setMemberDisabled } from "@/server/auth/team-members";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const patchSchema = z.object({ disabled: z.boolean() });

/** Deshabilitar o volver a habilitar una cuenta de equipo (solo el propietario). */
export const PATCH = withAuth(async (session, req: Request, ctx: Params) => {
  if (session.role !== "owner") {
    return apiError(403, "forbidden", "Solo el propietario puede gestionar las cuentas");
  }
  const body = await parseBody(req, patchSchema);
  if (!body.ok) return body.response;
  const { id } = await ctx.params;
  const r = await setMemberDisabled(session.organizationId, session.userId, id, body.data.disabled);
  if (!r.ok) return apiError(r.status, r.code, r.message);
  return Response.json({ ok: true });
});

/** Eliminar una cuenta de equipo (solo el propietario). */
export const DELETE = withAuth(async (session, _req: Request, ctx: Params) => {
  if (session.role !== "owner") {
    return apiError(403, "forbidden", "Solo el propietario puede gestionar las cuentas");
  }
  const { id } = await ctx.params;
  const r = await removeMember(session.organizationId, session.userId, id);
  if (!r.ok) return apiError(r.status, r.code, r.message);
  return Response.json({ ok: true, accountDeleted: r.accountDeleted ?? false });
});
