import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Tu cita",
  // Es un enlace personal: no es para el buscador.
  robots: { index: false, follow: false },
};

/** Enlaces de reserva (Paso 3) — escenografía PÚBLICA de la página donde el cliente gestiona su cita. */
export default function CitaLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <main className="relative flex min-h-screen items-start justify-center overflow-hidden bg-background p-4 sm:items-center">
      <div className="brand-grid absolute inset-0" aria-hidden />
      <div className="brand-glow brand-glow-a" aria-hidden />
      <div className="brand-glow brand-glow-b" aria-hidden />
      <div className="relative w-full max-w-xl py-6">{children}</div>
    </main>
  );
}
