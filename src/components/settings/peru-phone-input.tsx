"use client";

import { PhoneInput } from "@/components/negocio/fields";

const MAX_DIGITS = 9;

/** Lo guardado («+51 999 888 777», «999888777», un número viejo…) → solo los 9 dígitos nacionales. */
export function nationalDigits(stored: string): string {
  // Lo que guarda este mismo campo lleva «+51» al inicio: se quita aunque el número esté a medias («+51 9»), si no, el 51 se
  // contaría como dígitos tecleados y el campo se desordena mientras se escribe.
  const raw = stored.trim();
  let d = raw.replace(/\D+/g, "");
  if (/^\+\s*51/.test(raw)) d = d.slice(2);
  else if (d.length > MAX_DIGITS && d.startsWith("51")) d = d.slice(2);
  return d.slice(0, MAX_DIGITS);
}

/** «999888777» → «999 888 777» (espacio cada 3 dígitos). */
export const groupDigits = (d: string): string => d.replace(/(\d{3})(?=\d)/g, "$1 ");

/** Los 9 dígitos → lo que se guarda: «+51 999 888 777» (o vacío). */
export const storedPhone = (digits: string): string => (digits ? `+51 ${groupDigits(digits)}` : "");

/**
 * Adaptador del celular estándar del sistema (`PhoneInput`: bandera, +51 fijo, 9 dígitos de 3 en 3) para los formularios que
 * guardan el número como texto, «+51 999 888 777». Es el MISMO campo que Contactos, Equipo, Ventas y Citas.
 */
export function PeruPhoneInput({ id, value, onChange }: { id: string; value: string; onChange: (next: string) => void }) {
  const digits = nationalDigits(value);
  const incomplete = digits.length > 0 && digits.length < MAX_DIGITS;
  return (
    <div>
      <PhoneInput id={id} digits={digits} onChange={(d) => onChange(storedPhone(d))} invalid={incomplete} />
      {incomplete && <p className="mt-1 text-xs text-text-3">Faltan {MAX_DIGITS - digits.length} dígitos (son 9).</p>}
    </div>
  );
}
