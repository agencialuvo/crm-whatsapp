import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * Los enlaces de reserva (Paso 1) ahora viven en «Artefactos» (Paso A), con el listado y la edición en la misma página.
 * Esta ruta se conserva para no romper enlaces guardados ni marcadores: redirige y respeta `?evento=` y `?nuevo=`.
 */
export default async function EnlacesPage({ searchParams }: { searchParams: Promise<{ evento?: string; nuevo?: string }> }) {
  const { evento, nuevo } = await searchParams;
  const qs = new URLSearchParams();
  if (evento) qs.set("evento", evento);
  if (nuevo) qs.set("nuevo", nuevo);
  const query = qs.toString();
  redirect(`/artefactos${query ? `?${query}` : ""}`);
}
