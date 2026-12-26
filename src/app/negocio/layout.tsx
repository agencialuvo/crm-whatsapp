import type { Metadata } from "next";

export const metadata: Metadata = { title: "Negocio" };

/** Página de negocio — escenografía PÚBLICA (sin sesión ni menú), ancha para dos columnas en escritorio. */
export default function NegocioLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <main className="relative min-h-screen overflow-hidden bg-background p-4">
      <div className="brand-grid absolute inset-0" aria-hidden />
      <div className="brand-glow brand-glow-a" aria-hidden />
      <div className="relative mx-auto w-full max-w-6xl py-6">{children}</div>
    </main>
  );
}
