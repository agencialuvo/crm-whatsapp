import { z } from "zod";
import { parseBody, withAuth } from "@/lib/api";
import { REGULARIZE_MAX_LIMIT } from "@/lib/loyalty";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";
import { regularizeUnstampedSales } from "@/server/loyalty/regularize";

export const dynamic = "force-dynamic";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Las fechas van como AAAA-MM-DD");

const bodySchema = z
  .object({
    /** Sin `confirm: true` no se hace nada. */
    confirm: z.literal(true, { errorMap: () => ({ message: "Falta confirmar la regularización" }) }),
    /** Cuántas ventas mostró la vista previa para este rango: si ya no coincide, se pide revisar de nuevo. */
    expectedSales: z.number().int().min(1),
    from: day.nullish(),
    to: day.nullish(),
    limit: z.number().int().min(1).max(REGULARIZE_MAX_LIMIT).optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "La fecha inicial no puede ser posterior a la final" });

/**
 * Fidelización — regulariza ventas anteriores que hoy cumplirían las reglas y no tienen sello. Solo dueño o
 * administrador, con confirmación expresa tras la vista previa. NO dispara automatizaciones (ni «sello ganado» ni
 * «premio desbloqueado»). Idempotente: repetirla no duplica sellos.
 */
export const POST = withAuth(async (session, req: Request) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "loyalty");
  if (planBlocked) return planBlocked;
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  try {
    const result = await regularizeUnstampedSales(session.organizationId, {
      actorUserId: session.userId,
      from: body.data.from,
      to: body.data.to,
      limit: body.data.limit,
      expectedSales: body.data.expectedSales,
    });
    return Response.json(result);
  } catch (err) {
    return salonErrorResponse(err);
  }
});
