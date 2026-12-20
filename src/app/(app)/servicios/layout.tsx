import { notFound } from "next/navigation";
import { salonEnabled } from "@/server/business/flag";

/** El 404 del módulo apagado se decide antes de `loading.tsx`: con la respuesta ya en curso saldría como 200. */
export default function ServiciosLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  if (!salonEnabled()) notFound();
  return children;
}
