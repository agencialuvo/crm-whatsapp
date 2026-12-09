import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";

/**
 * Cuentas de equipo: deshabilitar, habilitar y eliminar. Solo las llama el propietario (la ruta lo comprueba).
 *
 *  - Deshabilitar: la cuenta conserva TODO (citas, ventas, historial), pero no puede entrar: `resolveMembership`
 *    ignora al miembro deshabilitado y se cierran sus sesiones abiertas. Se puede volver a habilitar.
 *  - Eliminar: quita al miembro de la organización y borra la cuenta si nada más la referencia; si algo del historial
 *    la sigue usando (p. ej. un turno de caja), la cuenta queda sin organización y sin sesiones (inservible) y se avisa.
 *
 * Nunca se actúa sobre uno mismo ni sobre el propietario, y todo va acotado a la organización de quien pide.
 */
export type TeamActionResult =
  | { ok: true; accountDeleted?: boolean }
  | { ok: false; status: 404 | 409; code: "not_found" | "self" | "owner"; message: string };

async function loadTarget(organizationId: string, memberId: string) {
  const [row] = await getDb()
    .select({ id: schema.member.id, userId: schema.member.userId, role: schema.member.role })
    .from(schema.member)
    .where(and(eq(schema.member.id, memberId), eq(schema.member.organizationId, organizationId)))
    .limit(1);
  return row ?? null;
}

async function guard(organizationId: string, actorUserId: string, memberId: string) {
  const target = await loadTarget(organizationId, memberId);
  if (!target) return { fail: { ok: false, status: 404, code: "not_found", message: "Esa cuenta no existe" } as const };
  if (target.userId === actorUserId) {
    return { fail: { ok: false, status: 409, code: "self", message: "No puedes hacerlo con tu propia cuenta" } as const };
  }
  if (target.role === "owner") {
    return { fail: { ok: false, status: 409, code: "owner", message: "La cuenta del propietario no se puede modificar" } as const };
  }
  return { target };
}

export async function setMemberDisabled(
  organizationId: string,
  actorUserId: string,
  memberId: string,
  disabled: boolean
): Promise<TeamActionResult> {
  const g = await guard(organizationId, actorUserId, memberId);
  if ("fail" in g && g.fail) return g.fail;
  const target = g.target!;
  const db = getDb();
  await db
    .update(schema.member)
    .set({ disabledAt: disabled ? new Date() : null })
    .where(and(eq(schema.member.id, memberId), eq(schema.member.organizationId, organizationId)));
  // Una sesión ya abierta no debe seguir viva con la cuenta deshabilitada.
  if (disabled) await db.delete(schema.session).where(eq(schema.session.userId, target.userId));
  return { ok: true };
}

export async function removeMember(
  organizationId: string,
  actorUserId: string,
  memberId: string
): Promise<TeamActionResult> {
  const g = await guard(organizationId, actorUserId, memberId);
  if ("fail" in g && g.fail) return g.fail;
  const target = g.target!;
  const db = getDb();
  await db
    .delete(schema.member)
    .where(and(eq(schema.member.id, memberId), eq(schema.member.organizationId, organizationId)));
  await db.delete(schema.session).where(eq(schema.session.userId, target.userId));
  // La cuenta en sí: solo si no pertenece a otra organización y nada del historial la referencia.
  const [otra] = await db
    .select({ id: schema.member.id })
    .from(schema.member)
    .where(eq(schema.member.userId, target.userId))
    .limit(1);
  if (otra) return { ok: true, accountDeleted: false };
  try {
    await db.delete(schema.user).where(eq(schema.user.id, target.userId));
    return { ok: true, accountDeleted: true };
  } catch {
    return { ok: true, accountDeleted: false };
  }
}

/** ¿La cuenta pertenece a un negocio donde fue deshabilitada (y a ninguno donde esté activa)? */
export async function isAccountDisabled(userId: string): Promise<boolean> {
  const rows = await getDb()
    .select({ disabledAt: schema.member.disabledAt })
    .from(schema.member)
    .where(eq(schema.member.userId, userId));
  return rows.length > 0 && rows.every((r) => r.disabledAt !== null);
}
