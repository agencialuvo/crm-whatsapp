"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { parseTimeInput } from "@/lib/salon/board-layout";
import { hhmm } from "@/lib/time/calendar";
import { hhmmTo12h } from "@/lib/time/slots";

const toValue = (text: string): string => {
  const minutes = parseTimeInput(text)[0];
  return minutes === undefined ? "" : hhmm(minutes);
};

/**
 * Una hora del día en a.m./p.m., igual en todos los equipos (el `<input type="time">` del navegador usa 24 h según su
 * idioma). Se escribe como se quiera («1045», «3 pm», «9:30 a.m.»). Hacia fuera sigue siendo `HH:mm`, o vacío si lo
 * escrito no es una hora.
 */
export function TimeInput({
  value,
  onChange,
  onBlur,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "value" | "onChange" | "type"> & {
  value: string;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(() => hhmmTo12h(value));

  // Un valor que llega de fuera se muestra; lo que se está escribiendo no se reformatea a media palabra.
  useEffect(() => {
    setText((current) => (toValue(current) === value ? current : hhmmTo12h(value)));
  }, [value]);

  return (
    <Input
      autoComplete="off"
      placeholder="Ej. 3:00 p.m."
      maxLength={12}
      {...props}
      value={text}
      aria-invalid={props["aria-invalid"] || (text.trim() !== "" && toValue(text) === "") || undefined}
      onChange={(e) => {
        setText(e.target.value);
        onChange(toValue(e.target.value));
      }}
      onBlur={(e) => {
        if (value) setText(hhmmTo12h(value));
        onBlur?.(e);
      }}
    />
  );
}
