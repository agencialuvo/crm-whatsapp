import { notFound } from "next/navigation";
import { automationsEnabled } from "@/server/automation/flag";

/** El 404 del módulo apagado se decide antes de `loading.tsx`: con la respuesta ya en curso saldría como 200. */
export default function AutomatizacionesLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  if (!automationsEnabled()) notFound();
  return children;
}
