# Seguimiento con plantilla de 2 botones («Sí, agendar» / «No por ahora»)

Cómo se conecta el seguimiento a las 72 h con dos botones de respuesta rápida, qué se mide y qué se configura en
**producción** (en `localhost` no se crean ni se aprueban plantillas en Meta).

## Qué hace el código

| Pieza | Dónde |
|---|---|
| Reglas puras: qué botón tocó, `payload` de cada botón, lectura de los botones que aprobó Meta, forma del embudo | `src/lib/segments/botones.ts` |
| La plantilla guarda sus botones (`template.buttons`), los manda a Meta al crearla, los conserva al editarla y los lee al sincronizar; al enviarla manda el `payload` de cada botón (`seg_si` / `seg_no`) | `src/server/whatsapp/templates.ts` (`createTemplate`, `editTemplate`, `syncTemplates`, `sendTemplate`) |
| La respuesta entra por la ingesta normal (`type: "button"` → `button.payload`) y se anota en la campaña | `src/server/segments/respuestas.ts` (`onInboundCampaignReply`), enganchado en `src/server/inbox/ingest.ts` |
| «Sí, agendar» | Queda anotado; el mensaje ya abrió la ventana de 24 h y el agente de IA (si está encendido) ofrece horarios con la agenda real. Un flujo con `wait_reply` también lo recibe como `confirmed` (`intentFromButtonId`). |
| «No por ahora» | Queda anotado y la persona no recibe otra campaña por 30 días (`declined_recently`, `decidirEnvio`). **No** es una baja: no toca `opted_out_at`. |
| Medición | `src/server/segments/metricas.ts` → `GET /api/segmentos/campanas/[id]/embudo` → bloque «Resultados» del detalle de campaña |
| Migración | `drizzle/0132_template_buttons_campaign_response.sql` |

Reglas de la respuesta: solo cuenta lo que **vino de un botón** (un «sí» tecleado lo lee el agente, no la campaña);
cuenta una vez por campaña (el primer botón gana); se asigna a la campaña más reciente a la que se le escribió, hasta
14 días después del envío.

## Qué se mide («Resultados» en el detalle de la campaña)

- **Embudo de envío:** a cuántos alcanzaba el segmento, a quién no se le escribió y por qué (ya agendó, ya es cliente,
  volvió a escribir, enfriamiento, baja, sin permiso…), en cola, enviados, entregados, leídos y fallidos.
- **Respuesta por botón:** «Sí, agendar», «No por ahora» y sin respuesta.
- **Conversión:** agendaron una cita o pagaron en Caja **después** del envío (hasta 30 días), y cuántos de quienes
  tocaron «Sí, agendar» agendaron.

«Entregados» y «leídos» salen del estado del mensaje que dejó el motor, que sube con los avisos de Meta: hasta que
llegue el aviso, el mensaje cuenta como enviado.

## Pasos manuales en PRODUCCIÓN

1. **Crear la plantilla con botones.** Desde la app: Ajustes → Plantillas → «Crear», categoría **Utilidad**, y en
   «Botones de respuesta rápida» pulsa «Usar botones de seguimiento (agendar / después)». Cada botón trae un texto por
   defecto («Sí, agendar» / «No por ahora») que puedes cambiar (p. ej. «Reservar cita» / «Más adelante», máx. 20
   caracteres): **el texto es libre, lo que hace cada botón no cambia** (ver abajo). (Los botones solo se eligen al
   crear: Meta no deja cambiarlos en una plantilla ya creada.) Meta la revisa; mientras tanto queda «pendiente».
   - Si prefieres crearla en el Administrador de WhatsApp de Meta, **la app solo ve las plantillas creadas desde la app**
     (la sincronización ignora las que no existen localmente). Créala desde la app.
2. **Esperar la aprobación** y pulsar «Actualizar estado». Verifica que la tarjeta de la plantilla muestre los dos
   botones (así se sabe que Meta los aprobó y que la sincronización los leyó).
3. **Crear el flujo manual** (Automatizaciones) con un paso «Enviar plantilla» que use esa plantilla, y encenderlo.
4. **Crear la campaña** en Segmentos con el flujo; por ejemplo «Escribió hace 72 h o más», «No agendó» y «Aún no es
   cliente».
5. **Verificar con 1 persona de prueba (tu propio número):** lánzala a una campaña de 1 destinatario, toca cada botón
   en tu teléfono y comprueba en el detalle: «Respuesta» sube en 1 y la burbuja entra a la Bandeja.
6. **Webhook:** el webhook de WhatsApp ya debe estar apuntando a producción (sin cambios); los botones de plantilla
   llegan como `messages[].type = "button"` con `button.payload`.

## Limitaciones conocidas

- En `localhost` no se puede aprobar una plantilla en Meta: el código se prueba con Graph simulada y Postgres
  (`pnpm test:db`: `template-buttons-live`, `segment-campaigns-botones-live`) y unitarias (`segments-botones`).
- **Texto visible vs. propósito:** cada botón de seguimiento se guarda como `{ text, purpose }` en `template.buttons`
  (sin migración: es JSON). `purpose` es `si` (agendar → payload `seg_si`) o `no` (después → `seg_no`) y no depende del
  texto: el payload, el enrutamiento del agente/`wait_reply`, el freno de 30 días y el embudo salen del propósito. A
  Meta solo viaja el texto; al sincronizar, el propósito se recupera del botón guardado con el mismo texto. Las
  plantillas anteriores (sin `purpose`) siguen funcionando: el propósito se deduce de «Sí, agendar» / «No por ahora».
  El embudo nombra siempre los dos botones por su propósito, sea cual sea el texto.
- Una plantilla que **ya existía** en Meta con botones y se envió sin `payload` también funciona: el `payload` que
  devuelve Meta es el rótulo y se reconoce por «Sí, agendar» / «No por ahora».
- «No por ahora» no silencia al agente de IA: si la persona sigue escribiendo, el agente responde como siempre. Lo que
  se evita es **insistirle con otra campaña**.
- La plantilla no avisa si le faltan los dos botones al elegirla en una campaña: sin ellos la campaña funciona igual,
  pero la sección «Respuesta» queda en cero.
