import { cn } from "@/lib/utils";

/**
 * El tope de caracteres de un campo, SIEMPRE visible debajo de él: «Máximo 500 caracteres · 120 escritos». Si el
 * texto (por ejemplo, uno pegado) se pasa, lo dice en rojo y cuántos sobran.
 */
export function CharCounter({ length, max, id }: { length: number; max: number; id?: string }) {
  const over = length > max;
  const fmt = (n: number) => n.toLocaleString("es");
  return (
    <p id={id} role={over ? "alert" : undefined} className={cn("text-xs", over ? "font-medium text-danger-text" : "text-text-3")}>
      Máximo {fmt(max)} caracteres · {fmt(length)} {length === 1 ? "escrito" : "escritos"}
      {over && ` · sobran ${fmt(length - max)}: acórtalo para poder guardar`}
    </p>
  );
}
