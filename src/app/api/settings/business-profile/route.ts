import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import { profileIssue, profilePutSchema } from "@/lib/business-profile";
import { getBusinessProfile, saveBusinessProfile } from "@/server/business-profile";

export const dynamic = "force-dynamic";

/** Perfil del negocio (descripción, modalidad, ubicación, contacto y redes) de la organización de la sesión. */
export const GET = withAuth(async (session) => {
  return Response.json({ profile: await getBusinessProfile(session.organizationId) });
});

/** Solo el dueño o un administrador: es lo que el negocio dice de sí mismo. */
export const PUT = withAuth(async (session, req: Request) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el dueño o un administrador puede cambiar el perfil del negocio");
  }
  const body = await parseBody(req, profilePutSchema);
  if (!body.ok) return body.response;
  const issue = profileIssue(body.data);
  if (issue) return apiError(422, "invalid_profile", issue.message, { field: issue.field });
  const profile = await saveBusinessProfile(session.organizationId, body.data);
  return Response.json({ profile });
});
