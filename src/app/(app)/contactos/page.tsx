import { ContactsClient } from "@/components/contacts/contacts-client";
import { canConfigure } from "@/lib/auth/roles";
import { getSessionOrNull } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function ContactsPage() {
  // Registrar el permiso de WhatsApp es de quien configura: el servidor lo exige; esto solo decide si se enseña el control.
  const session = await getSessionOrNull();
  return <ContactsClient canConfigure={canConfigure(session?.role)} />;
}
