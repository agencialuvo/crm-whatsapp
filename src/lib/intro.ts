/**
 * La animación de entrada se ve UNA vez, justo después de iniciar sesión. Se avisa con una cookie corta (y no con
 * estado del cliente) para que el servidor pinte la cortina en la primera respuesta: así el sistema no asoma antes.
 */
export const INTRO_COOKIE = "lia_intro";

export function marcarIntro(): void {
  document.cookie = `${INTRO_COOKIE}=1; path=/; max-age=60; samesite=lax`;
}

export function borrarIntro(): void {
  document.cookie = `${INTRO_COOKIE}=; path=/; max-age=0; samesite=lax`;
}
