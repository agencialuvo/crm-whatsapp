import { notFound } from "next/navigation";
import { agendaEnabled } from "@/server/agenda/flag";

/** El 404 del módulo apagado se decide antes de `loading.tsx`: con la respuesta ya en curso saldría como 200. */
export default function CitasLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  if (!agendaEnabled()) notFound();
  return children;
}
