import { notFound } from "next/navigation";
import { PublicBookingClient } from "@/components/reservar/public-booking-client";
import { agendaEnabled } from "@/server/agenda/flag";
import { resolvePublicEvent } from "@/server/agenda/event-types";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ orgSlug: string; eventSlug: string }> }) {
  const { orgSlug, eventSlug } = await params;
  if (!agendaEnabled()) return {};
  const found = await resolvePublicEvent(orgSlug, eventSlug);
  return found.ok ? { title: `${found.ctx.event.name} · ${found.ctx.organizationName}` } : {};
}

export default async function ReservarPage({ params }: { params: Promise<{ orgSlug: string; eventSlug: string }> }) {
  if (!agendaEnabled()) notFound();
  const { orgSlug, eventSlug } = await params;
  const found = await resolvePublicEvent(orgSlug, eventSlug);
  if (!found.ok) {
    if (found.reason === "paused") {
      return (
        <div className="mx-auto max-w-xl rounded-xl border bg-card p-6 text-center shadow-sm">
          <h1 className="text-lg font-bold">Este evento no está recibiendo reservas por ahora</h1>
          <p className="mt-2 text-sm text-text-3">Vuelve a intentarlo más tarde o escríbele directamente al negocio.</p>
        </div>
      );
    }
    notFound();
  }
  return <PublicBookingClient orgSlug={orgSlug} eventSlug={eventSlug} organizationName={found.ctx.organizationName} initialEvent={found.ctx.event} />;
}
