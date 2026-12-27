import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LegalPage, LegalValue } from "@/components/legal/legal-page";
import { legalRedirectUrl, legalValue } from "@/lib/legal";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Eliminación de datos" };

/**
 * Instrucciones de eliminación de datos (la URL que Meta pide en la configuración de la app). El procedimiento es
 * manual: lo atiende una persona del negocio por el correo legal.
 */
export default function EliminacionDatosPage() {
  const externa = legalRedirectUrl("/eliminacion-de-datos");
  if (externa) redirect(externa);
  return (
    <LegalPage title="Eliminación de datos">
      <p>Para que eliminemos tus datos personales (contacto, mensajes, citas y compras):</p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          Escribe a <LegalValue value={legalValue("LEGAL_CORREO")} /> con el asunto «Eliminar mis datos».
        </li>
        <li>Indica el teléfono o la cuenta con la que hablaste con el negocio, para ubicar tu registro.</li>
        <li>Confirmaremos tu identidad y atenderemos la solicitud en un plazo razonable; te avisaremos al terminar.</li>
      </ol>
      <p>
        Algunos datos pueden conservarse el tiempo que exija la ley (por ejemplo, comprobantes de ventas). Plazo de conservación:{" "}
        <LegalValue value={legalValue("LEGAL_RETENCION")} />.
      </p>
      <p>Para dejar de recibir mensajes automáticos basta responder «BAJA».</p>
    </LegalPage>
  );
}
