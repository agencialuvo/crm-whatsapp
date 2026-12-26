import { notFound } from "next/navigation";
import { ManagedBookingClient } from "@/components/reservar/managed-booking-client";
import { agendaEnabled } from "@/server/agenda/flag";
import { resolveManagedBooking, viewOf } from "@/server/agenda/booking-manage";

export const dynamic = "force-dynamic";

/** Enlaces de reserva (Paso 3) — la página donde el cliente ve, reprograma o cancela SU cita (la llave es el enlace). */
export default async function CitaPage({ params }: { params: Promise<{ token: string }> }) {
  if (!agendaEnabled()) notFound();
  const { token } = await params;
  const ctx = await resolveManagedBooking(token);
  if (!ctx) notFound();
  return <ManagedBookingClient token={token} initial={await viewOf(ctx)} />;
}
