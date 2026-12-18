/**
 * Última red antes de que un mensaje del agente llegue al cliente: ninguna hora sale en 24 h. PURA.
 *
 * El prompt ya lo pide y las listas y confirmaciones del sistema ya salen en 12 h (`format12h`), pero el texto que
 * redacta el modelo (o que copia del conocimiento del negocio) no tiene garantía. Aquí solo cambia la escritura de la
 * hora: la zona horaria y el instante no se tocan.
 *
 * «Delata 24 h» una hora de 13 a 23, la medianoche («00:30») o el cero delante («09:00»). Si el mensaje trae alguna,
 * las demás horas sin marca se leen en el mismo formato («de 10:00 a 19:00»). Si no trae ninguna, no se toca nada:
 * «a las 4:00» puede querer decir la tarde y ponerle «a.m.» sería inventar.
 */

import { hhmmTo12h } from "@/lib/time/slots";

const ENLACE = /((?:https?:\/\/|www\.)\S+)/i;
/** «19:30», «19:30:00», «19:30 h», «14:00 p.m.». No entra en fechas ISO (`T19:00:00Z`) ni en números más largos. */
const HORA =
  /(?<![\d:.T])([01]?\d|2[0-3]):([0-5]\d)(?::00)?(?![\d:])(\s*(?:hrs?|hs|h|horas)(?![a-záéíóúñ]))?(\s*(?:[ap]\.\s?m\.|[ap]m(?![a-záéíóúñ])|de la (?:mañana|tarde|noche)|del mediod[ií]a))?/gi;
/** Sin minutos: «a las 15», «hasta las 20 h». Solo 13–23 y si ahí termina la idea (no «las 20 primeras»). */
const HORA_EN_PUNTO =
  /\b((?:a|hasta|desde|de) las )(1[3-9]|2[0-3])(?:\s*(?:hrs?|hs|h|horas)(?![a-záéíóúñ])|(?=\s*(?:[,;!?)\n]|\.(?!\d)|$|(?:y|o|a|hasta) )))/gi;

const delata24 = (hora: string) => Number(hora) >= 13 || Number(hora) === 0 || /^0\d$/.test(hora);

/** «3:00 p.m..» → «3:00 p.m.»: la abreviatura ya cierra la frase. */
const sinPuntoDoble = (texto: string) => texto.replace(/([ap]\.m\.)\.(?!\.)/g, "$1");

function convertir(texto: string): string {
  const hay24 =
    [...texto.matchAll(HORA)].some((m) => delata24(m[1]!)) || new RegExp(HORA_EN_PUNTO.source, "i").test(texto);
  if (!hay24) return texto;
  return texto
    .replace(HORA, (todo, h: string, min: string, sufijo?: string, marca?: string) => {
      // Ya dice mañana/tarde/p.m.: solo se corrige si además venía en 24 h («14:00 p.m.»).
      if (marca && !(Number(h) >= 13 || Number(h) === 0)) return todo;
      // «1:30 horas» es una duración, no una hora.
      if (sufijo && !delata24(h)) return todo;
      return hhmmTo12h(`${h}:${min}`);
    })
    .replace(HORA_EN_PUNTO, (_, antes: string, h: string) => `${antes}${hhmmTo12h(`${h}:00`)}`);
}

export function a12Horas(texto: string): string {
  // Los enlaces (índices impares del split) no se tocan.
  const salida = texto
    .split(ENLACE)
    .map((parte, i) => (i % 2 ? parte : convertir(parte)))
    .join("");
  return salida === texto ? texto : sinPuntoDoble(salida);
}
