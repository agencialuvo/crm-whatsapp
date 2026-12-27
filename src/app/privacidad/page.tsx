import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LegalPage, LegalValue } from "@/components/legal/legal-page";
import { legalRedirectUrl, legalValue } from "@/lib/legal";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Política de privacidad" };

/**
 * Página pública base. El texto es un borrador técnico de lo que el sistema hace con los datos; la razón social,
 * RUC, domicilio, correo y plazos salen de `LEGAL_*` y, si faltan, se ven como `[COMPLETAR: …]`. Debe revisarlo
 * asesoría legal antes de publicarse.
 */
export default function PrivacidadPage() {
  const externa = legalRedirectUrl("/privacidad");
  if (externa) redirect(externa);
  return (
    <LegalPage title="Política de privacidad">
      <p>
        Responsable del tratamiento: <LegalValue value={legalValue("LEGAL_RAZON_SOCIAL")} /> (<LegalValue value={legalValue("LEGAL_RUC")} />),
        con domicilio en <LegalValue value={legalValue("LEGAL_DOMICILIO")} />. Contacto de privacidad:{" "}
        <LegalValue value={legalValue("LEGAL_CORREO")} />.
      </p>
      <h2 className="text-lg font-medium">Qué datos tratamos</h2>
      <p>
        Datos de contacto (nombre, teléfono o identificador del canal), los mensajes que intercambias con el negocio por WhatsApp
        y otros canales conectados, tus citas y compras, y los datos técnicos mínimos de la cuenta (correo y registros de acceso).
      </p>
      <h2 className="text-lg font-medium">Para qué</h2>
      <p>
        Atender tus consultas, agendar y recordar citas, registrar ventas y mejorar la atención. Parte de las respuestas puede
        redactarlas un asistente de inteligencia artificial; el contenido de la conversación se envía al proveedor de IA configurado
        por el negocio solo para generar esa respuesta.
      </p>
      <h2 className="text-lg font-medium">Con quién se comparte</h2>
      <p>
        Con Meta (WhatsApp, Instagram, Messenger) para entregar los mensajes, con el proveedor de IA y, si el negocio los activa, con
        Google Calendar, Cloudflare y la pasarela de pago. No vendemos tus datos.
      </p>
      <h2 className="text-lg font-medium">Cuánto tiempo los conservamos</h2>
      <p>
        <LegalValue value={legalValue("LEGAL_RETENCION")} />
      </p>
      <h2 className="text-lg font-medium">Tus derechos</h2>
      <p>
        Puedes pedir acceso, rectificación o eliminación de tus datos, o dejar de recibir mensajes escribiendo «BAJA». Mira cómo en{" "}
        <a className="underline" href="/eliminacion-de-datos">eliminación de datos</a>. Ley aplicable: <LegalValue value={legalValue("LEGAL_PAIS")} />.
      </p>
    </LegalPage>
  );
}
