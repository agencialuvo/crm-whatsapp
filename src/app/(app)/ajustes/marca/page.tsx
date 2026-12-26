import { redirect } from "next/navigation";

/** La pantalla se llamaba «Marca» y ahora es «Perfil» (`/ajustes/negocio/perfil`). Los enlaces viejos siguen llegando. */
export default function LegacyBrandSettingsPage(): never {
  redirect("/ajustes/negocio/perfil");
}
