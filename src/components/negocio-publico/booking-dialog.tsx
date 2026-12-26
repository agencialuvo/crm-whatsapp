"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Modal } from "@/components/negocio/modal";
import { PublicBookingClient } from "@/components/reservar/public-booking-client";
import type { PublicEvent } from "@/server/agenda/event-types";

export type BookingTarget = { orgSlug: string; eventSlug: string };

/** `/reservar/<negocio>/<evento>` → a qué reserva apunta un enlace (`null` si no es una reserva en línea). */
export function bookingTarget(href: string | null | undefined): BookingTarget | null {
  const m = /^\/reservar\/([^/?#]+)\/([^/?#]+)$/.exec(href ?? "");
  if (!m) return null;
  try {
    return { orgSlug: decodeURIComponent(m[1]!), eventSlug: decodeURIComponent(m[2]!) };
  } catch {
    return null;
  }
}

/**
 * La reserva como ventana emergente sobre la Página de negocio: el mismo flujo público de siempre (horarios reales,
 * profesional, datos y confirmación) sin salir de la página.
 */
export function BookingDialog({ target, pageName, onClose }: { target: BookingTarget; /** Nombre de la página de negocio que se eligió; tiene prioridad sobre el nombre de la marca. */ pageName?: string; onClose: () => void }) {
  const [data, setData] = useState<{ event: PublicEvent; organizationName: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [step, setStep] = useState<"pick" | "details">("pick");
  // Con una reserva a medias, salir pide confirmación; ya reservada (o sin cargar) se cierra directo.
  const requestClose = () => (data && !done ? setConfirmExit(true) : onClose());
  useEffect(() => {
    let alive = true;
    apiFetch<{ event: PublicEvent; organizationName: string }>(`/api/reservar/${encodeURIComponent(target.orgSlug)}/${encodeURIComponent(target.eventSlug)}`)
      .then((r) => alive && setData(r))
      .catch((err) => alive && setError(describeError(err)));
    return () => {
      alive = false;
    };
  }, [target.orgSlug, target.eventSlug]);

  return (
    <Modal hideTitle={step === "pick" || !data || done} eyebrow={data && step === "pick" ? pageName || data.organizationName : undefined} title={step === "details" && !done ? "Revisar y confirmar" : data?.event.name ?? "Agendar"} onClose={requestClose} size="lg">
      {error ? (
        <p role="alert" className="text-sm text-danger-text">{error}</p>
      ) : data ? (
        <PublicBookingClient layout="modal" orgSlug={target.orgSlug} eventSlug={target.eventSlug} organizationName={pageName || data.organizationName} initialEvent={data.event} onDone={() => setDone(true)} onStep={setStep} />
      ) : (
        <p className="py-6 text-center text-sm text-text-3">Cargando…</p>
      )}
      {confirmExit && (
        <Modal title="¿Cancelar reserva?" description="¿Seguro que quieres cancelar la reserva? Los cambios no guardados se perderán." onClose={() => setConfirmExit(false)} size="sm" closeButton={false}>
          <div className="space-y-2">
            <Button type="button" className="w-full" onClick={() => setConfirmExit(false)}>Continuar reservando</Button>
            <Button type="button" variant="outline" className="w-full" onClick={onClose}>Sí, descartar</Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
