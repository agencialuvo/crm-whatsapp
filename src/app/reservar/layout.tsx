import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Reservar una cita",
  // Es un enlace para compartir con clientes concretos, no para el buscador.
  robots: { index: false, follow: false },
};

/** Enlaces de reserva — escenografía PÚBLICA (sin sesión ni menú), misma de la entrada a la app. */
export default function ReservarLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <main className="relative flex min-h-screen items-start justify-center overflow-hidden bg-background p-4 sm:items-center">
      <div className="brand-grid absolute inset-0" aria-hidden />
      <div className="brand-glow brand-glow-a" aria-hidden />
      <div className="brand-glow brand-glow-b" aria-hidden />
      <div className="relative w-full max-w-4xl py-6">{children}</div>
    </main>
  );
}
