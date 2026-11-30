import { cache } from "react";
import { headers } from "next/headers";
import { getAuth } from "@/lib/auth";
import { resolveMembership } from "@/server/auth/on-signup";

export type SessionContext = {
  userId: string;
  organizationId: string;
  role: string;
};

export class UnauthorizedError extends Error {
  constructor(message = "No autenticado") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/**
 * La sesión de Better Auth de ESTA petición. `cache` la memoriza solo durante el render de una petición del
 * servidor: el layout y la página (y cada guardia que llamen) comparten una sola lectura en vez de repetirla.
 * No es una caché entre peticiones: la siguiente vuelve a leer la base, así que una sesión revocada se corta
 * igual que antes. Fuera de un render (rutas de API) `cache` no memoriza: cada llamada lee como siempre.
 */
export const getRequestAuthSession = cache(async () =>
  getAuth().api.getSession({ headers: await headers() })
);

/** La membresía (org + rol) de un usuario, memorizada igual que la sesión: una lectura por petición. */
const membershipFor = cache((userId: string) => resolveMembership(userId));

/**
 * Sesión + organización activa para route handlers y server components.
 * Lanza UnauthorizedError si no hay sesión u organización.
 */
export async function requireSession(): Promise<SessionContext> {
  const session = await getRequestAuthSession();
  if (!session) throw new UnauthorizedError();
  // La sesión puede crearse antes de que la membresía exista (registro
  // inicial) — la membresía en BD es la fuente de verdad de org + rol.
  const membership = await membershipFor(session.user.id);
  if (!membership) {
    throw new UnauthorizedError("Sesión sin organización activa");
  }
  return {
    userId: session.user.id,
    organizationId: membership.organizationId,
    role: membership.role,
  };
}

/** Igual que requireSession pero devuelve null en vez de lanzar. */
export async function getSessionOrNull(): Promise<SessionContext | null> {
  try {
    return await requireSession();
  } catch {
    return null;
  }
}
