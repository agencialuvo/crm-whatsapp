"use client";

import { useEffect, useRef } from "react";
import {
  debeHacerCatchUpAlVolver,
  debeReconectarPorSilencio,
  SSE_REVISION_MS,
} from "@/lib/sse-watchdog";

export type EventHandlers = {
  onMessageNew?: (data: { conversationId: string; message: unknown }) => void;
  onMessageStatus?: (data: {
    conversationId: string;
    messageId: string;
    status: string;
    /** Motivo, presente solo cuando status = "failed". */
    error?: string | null;
  }) => void;
  onConversationUpdated?: (data: { conversation: unknown }) => void;
  /** 042 — Se marcó leída una conversación (el contador quedó en `unreadCount`). */
  onConversationRead?: (data: { conversationId: string; unreadCount: number }) => void;
  /** 044 — Un lead se movió, nació o cambió (el tablero pide un delta agrupado). */
  onPipelineLead?: (data: { leadId: string; stageId: string; fromStageId: string | null }) => void;
  /** 044 — Se renumeró el orden de estas columnas del tablero. */
  onPipelineReordered?: (data: { stageIds: string[] }) => void;
  /** 026 */
  onConversationDeleted?: (data: {
    conversationId: string;
    contactId: string;
    contactDeleted: boolean;
  }) => void;
  onLabRun?: (data: {
    runId: string;
    status: string;
    progress: { done: number; total: number };
    score?: number | null;
  }) => void;
  /** 015 — Algo cambió en la agenda (también cuando agenda la IA). */
  onBookingUpdated?: (data: { bookingId: string }) => void;
  /** Una notificación nueva para el equipo (la campanita). */
  onNotificationNew?: (data: { notificationId: string }) => void;
  /** Se llama tras RECONECTAR (no en la conexión inicial): catch-up con refetch. */
  onReconnect?: () => void;
};

/**
 * Suscripción SSE de la bandeja (contrato sse.md). EventSource reconecta
 * solo tras un error; el servidor no garantiza replay, así que al reconectar el consumidor
 * debe refetch con `since=` (onReconnect).
 *
 * Además de eso: un vigilante de silencio (si no llega NADA, ni el `event: ping` de 25 s, en 60 s se cierra y se
 * vuelve a abrir, y se hace catch-up) y un catch-up al volver a la pestaña tras haber estado oculta.
 */
export function useEvents(handlers: EventHandlers): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    let source: EventSource | null = null;
    let cerrado = false;
    let hadError = false;
    let ultimaActividad = Date.now();
    let ocultaDesde: number | null = document.hidden ? Date.now() : null;
    const marcar = () => {
      ultimaActividad = Date.now();
    };

    const conectar = () => {
      const es = new EventSource("/api/events");
      source = es;
      const listen = <T,>(type: string, handler: (data: T) => void) => {
        es.addEventListener(type, (ev) => {
          marcar();
          try {
            handler(JSON.parse((ev as MessageEvent).data) as T);
          } catch {
            // evento malformado: ignorar
          }
        });
      };

      listen("ping", () => {});
      listen("message.new", (d) => handlersRef.current.onMessageNew?.(d as never));
      listen("message.status", (d) => handlersRef.current.onMessageStatus?.(d as never));
      listen("conversation.updated", (d) => handlersRef.current.onConversationUpdated?.(d as never));
      listen("conversation.read", (d) => handlersRef.current.onConversationRead?.(d as never));
      listen("conversation.deleted", (d) => handlersRef.current.onConversationDeleted?.(d as never));
      listen("pipeline.lead", (d) => handlersRef.current.onPipelineLead?.(d as never));
      listen("pipeline.reordered", (d) => handlersRef.current.onPipelineReordered?.(d as never));
      listen("lab.run", (d) => handlersRef.current.onLabRun?.(d as never));
      listen("booking.updated", (d) => handlersRef.current.onBookingUpdated?.(d as never));
      listen("notification.new", (d) => handlersRef.current.onNotificationNew?.(d as never));

      es.onerror = () => {
        hadError = true;
      };
      es.onopen = () => {
        marcar();
        if (hadError) {
          hadError = false;
          handlersRef.current.onReconnect?.();
        }
      };
    };

    /** Cierra la conexión (posiblemente zombi) y abre otra; lo que se perdió entretanto se recupera con catch-up. */
    const reconectar = () => {
      if (cerrado) return;
      source?.close();
      marcar();
      hadError = false;
      conectar();
      handlersRef.current.onReconnect?.();
    };

    conectar();

    const vigilante = setInterval(() => {
      if (debeReconectarPorSilencio(ultimaActividad, Date.now(), document.hidden)) reconectar();
    }, SSE_REVISION_MS);

    const alCambiarVisibilidad = () => {
      if (document.hidden) {
        ocultaDesde = Date.now();
        return;
      }
      const catchUp = debeHacerCatchUpAlVolver(ocultaDesde, Date.now());
      ocultaDesde = null;
      // Si la conexión murió mientras dormía la pestaña, `reconectar` ya hace el catch-up; si no, se pide aparte.
      if (debeReconectarPorSilencio(ultimaActividad, Date.now(), false)) reconectar();
      else if (catchUp) handlersRef.current.onReconnect?.();
    };
    document.addEventListener("visibilitychange", alCambiarVisibilidad);

    return () => {
      cerrado = true;
      clearInterval(vigilante);
      document.removeEventListener("visibilitychange", alCambiarVisibilidad);
      source?.close();
    };
  }, []);
}
