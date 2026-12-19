import Image from "next/image";
import logoLia from "@/medios/lia-logo.png";

/**
 * Pantalla de entrada con la escenografía del hero de vocerocrm.com: papel
 * frío, rejilla difuminada y dos resplandores (esmeralda) detrás del
 * formulario.
 *
 * El logo (`src/medios/lia-logo.png`) y el titular son siempre los de la
 * plataforma, no los de Ajustes → Marca. El titular se muestra tal cual está
 * escrito, sin partirlo ni adornarlo.
 */
export default function AuthLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <main className="auth-screen relative flex min-h-screen items-center justify-center overflow-hidden bg-[#f8fafcbd] p-4">
      <div className="brand-grid absolute inset-0" aria-hidden />
      <div className="brand-glow brand-glow-a" aria-hidden />
      <div className="brand-glow brand-glow-b" aria-hidden />

      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-5 text-center">
          <Image
            src={logoLia}
            alt="LIA"
            priority
            unoptimized
            className="h-auto w-40"
          />
          <h1 className="text-[20px] font-medium leading-tight tracking-[-0.03em]">
            Partners de escalabilidad operativa y crecimiento de ventas
          </h1>
        </div>
        {children}
      </div>
    </main>
  );
}
