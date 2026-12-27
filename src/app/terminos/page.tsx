import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LegalPage, LegalValue } from "@/components/legal/legal-page";
import { legalRedirectUrl, legalValue } from "@/lib/legal";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Términos y condiciones" };

/** Página pública base: borrador técnico con marcadores `[COMPLETAR: …]`; debe revisarlo asesoría legal. */
export default function TerminosPage() {
  const externa = legalRedirectUrl("/terminos");
  if (externa) redirect(externa);
  return (
    <LegalPage title="Términos y condiciones">
      <p>
        Este servicio lo presta <LegalValue value={legalValue("LEGAL_RAZON_SOCIAL")} /> (<LegalValue value={legalValue("LEGAL_RUC")} />),
        domicilio <LegalValue value={legalValue("LEGAL_DOMICILIO")} />. Contacto: <LegalValue value={legalValue("LEGAL_CORREO")} />.
      </p>
      <h2 className="text-lg font-medium">Uso del servicio</h2>
      <p>
        Al usar el sistema aceptas hacerlo de forma lícita, mantener la confidencialidad de tu cuenta y respetar las políticas de
        WhatsApp y Meta al enviar mensajes. Eres responsable de contar con el consentimiento de las personas a las que escribes.
      </p>
      <h2 className="text-lg font-medium">Asistente de inteligencia artificial</h2>
      <p>
        Las respuestas automáticas pueden contener errores; el negocio debe supervisarlas. No sustituyen asesoría profesional.
      </p>
      <h2 className="text-lg font-medium">Suscripción, pagos y cancelación</h2>
      <p>Las condiciones comerciales, precios y reembolsos las define el titular: <LegalValue value={legalValue("LEGAL_RAZON_SOCIAL")} />.</p>
      <h2 className="text-lg font-medium">Datos personales</h2>
      <p>
        El tratamiento de datos se describe en la <a className="underline" href="/privacidad">política de privacidad</a>.
      </p>
      <h2 className="text-lg font-medium">Ley aplicable</h2>
      <p><LegalValue value={legalValue("LEGAL_PAIS")} /></p>
    </LegalPage>
  );
}
