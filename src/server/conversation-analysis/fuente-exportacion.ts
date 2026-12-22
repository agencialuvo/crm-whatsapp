import { mensajesAnalizables, esTelefono, llaveDeTelefono, normalizarNombre } from "@/lib/conversation-analysis/exportacion";
import { partesDeNombre } from "@/lib/conversation-analysis/anonimizar";
import type { Candidata } from "@/lib/conversation-analysis/muestreo";
import { isIgnoredByKeys } from "@/lib/ignored-number";
import { ignoredKeySet } from "@/server/ai/ignored";
import type { ChatExportado, LecturaExportacion } from "./exportacion";
import type { DatosConversacion, FuenteChats } from "./fuentes";
import type { SeleccionCandidatas } from "./seleccion";

/**
 * La fuente «exportación»: los chats que el dueño subió, EN MEMORIA. Nada de esto toca la base ni el disco; el objeto
 * vive mientras dure la corrida y se descarta. Un chat exportado no trae el teléfono del cliente salvo cuando el
 * contacto no está guardado (entonces su «nombre» ES el número); por eso:
 *  - si el número del título o del autor está en la lista de ignorados, el chat se excluye (igual que en el CRM);
 *  - si no hay número que comparar, se cuenta en `sinNumeroVerificable` y quien sube puede sacarlo con `excluir`.
 */

export type OpcionesFuenteExportacion = {
  /** Zona horaria del negocio: la hora del archivo es la del teléfono que exportó. */
  zonaHoraria: string;
  /** Títulos/nombres de chats que quien sube pidió dejar fuera. */
  excluir?: string[];
};

const MS_DIA = 86_400_000;

type Interno = { id: string; chat: ChatExportado; llaves: string[] };

export async function fuenteExportacion(
  organizationId: string,
  lectura: Pick<LecturaExportacion, "chats">,
  opts: OpcionesFuenteExportacion
): Promise<FuenteChats> {
  // La lista se lee UNA vez y se compara en memoria. Si la base falla, LANZA: ante la duda no se analiza (cierra).
  const ignoradas = await ignoredKeySet(organizationId, "whatsapp");
  const excluir = new Set((opts.excluir ?? []).map(normalizarNombre).filter(Boolean));

  const todos: Interno[] = lectura.chats.map((chat, i) => {
    const llaves = [chat.titulo, chat.roles.cliente]
      .map((t) => (t ? llaveDeTelefono(t) : null))
      .filter((k): k is string => !!k);
    return { id: `exp_${i + 1}`, chat, llaves };
  });
  const porId = new Map(todos.map((t) => [t.id, t]));

  const fechaDe = (c: ChatExportado, quien: "in" | "out") => {
    const msgs = mensajesAnalizables(c.chat, c.roles, opts.zonaHoraria).filter((m) => m.direction === quien);
    return msgs.length ? new Date(Math.max(...msgs.map((m) => m.createdAt.getTime()))) : null;
  };

  return {
    tipo: "exportacion",
    async listar(ahora, params): Promise<SeleccionCandidatas> {
      const desde = ahora.getTime() - params.ventanaDias * MS_DIA;
      let excluidasIgnoradas = 0;
      let excluidasPorUsuario = 0;
      let sinNumeroVerificable = 0;
      let fueraDeVentana = 0;
      const candidatas: Candidata[] = [];
      for (const t of todos) {
        const nombres = [t.chat.titulo, t.chat.roles.cliente].filter((x): x is string => !!x);
        if (nombres.some((n) => excluir.has(normalizarNombre(n)))) {
          excluidasPorUsuario++;
          continue;
        }
        if (t.llaves.some((k) => isIgnoredByKeys({ channel: "whatsapp", waIdentity: k, phone: k }, ignoradas))) {
          excluidasIgnoradas++;
          continue;
        }
        if (t.llaves.length === 0) sinNumeroVerificable++;

        const msgs = mensajesAnalizables(t.chat.chat, t.chat.roles, opts.zonaHoraria);
        const ultimo = msgs.reduce((m, x) => Math.max(m, x.createdAt.getTime()), 0);
        if (ultimo < desde) {
          fueraDeVentana++;
          continue;
        }
        const cliente = msgs.filter((m) => m.direction === "in").length;
        candidatas.push({
          id: t.id,
          isTest: false,
          channel: "whatsapp",
          mensajesCliente: cliente,
          mensajesEquipo: msgs.length - cliente,
          mensajes: msgs.length,
          // Un chat exportado no sabe de citas ni de traspasos: solo entra por «abandono» o «larga».
          tieneCita: false,
          traspaso: false,
          ultimoEntrante: fechaDe(t.chat, "in"),
          ultimoSaliente: fechaDe(t.chat, "out"),
        });
      }
      return {
        candidatas,
        excluidasIgnoradas,
        detalle: { chatsSubidos: todos.length, excluidasPorUsuario, sinNumeroVerificable, fueraDeVentana },
      };
    },

    async cargar(conversationId, maxMensajes): Promise<DatosConversacion | null> {
      const t = porId.get(conversationId);
      if (!t) return null;
      // Segunda barrera, como en la base: el número se vuelve a comparar con la lista vigente.
      try {
        const vigentes = await ignoredKeySet(organizationId, "whatsapp");
        if (t.llaves.some((k) => isIgnoredByKeys({ channel: "whatsapp", waIdentity: k, phone: k }, vigentes))) return null;
      } catch {
        return null;
      }
      const msgs = mensajesAnalizables(t.chat.chat, t.chat.roles, opts.zonaHoraria).sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
      );
      const nombres = [t.chat.roles.cliente, t.chat.roles.equipo, t.chat.titulo ?? ""]
        .filter((n) => n && !esTelefono(n))
        .flatMap((n) => partesDeNombre(n));
      return { mensajes: msgs.slice(-maxMensajes), nombres };
    },
  };
}
