# Segmentos y campañas a contactos existentes — diseño técnico

Estado: **Pasos 1, 2 y 3 hechos** (vista previa de solo lectura, registro de interés y campañas con envío controlado). Paso 4 pendiente. `[V]` = verificado en código/pruebas ·
`[I]` = decisión propuesta o inferida.

## Qué hace el Paso 1

`/automatizaciones/segmentos` responde: «con estos filtros, ¿a cuántos contactos se les podría escribir y por qué no a los
demás?». **No envía, no encola y no escribe ninguna tabla** `[V]` (la prueba `segments-live` lo comprueba contando filas).
Detrás de la bandera `AUTOMATIONS`, solo dueño/administrador (mismo trato que Automatizaciones).

## 1. Filtros y criterios

| Filtro | Definición | Fuente |
|---|---|---|
| Ya es cliente | Tiene una venta con su `contact_id` **o** una cita `realizada` `[I]` (la cita realizada sin cobro también lo deja de ser «nuevo»). Las ventas de mostrador sin contacto no cuentan. | `service_sale`, `booking` |
| No agendó | Sin citas en `agendada`, `realizada`, `no_show` ni `pendiente_pago`: sin citas o solo `cancelada`. Bloqueos (`kind='block'`) y citas de prueba no cuentan. | `booking` |
| Tiene cita pendiente / Asistió / No llegó | `agendada`·`pendiente_pago` / `realizada` / `no_show` sin ninguna `realizada` `[I]` | `booking` |
| Escribió hace ≥ N días | `coalesce(conversation.last_inbound_at, contact.created_at) ≤ ahora − N días`. Evita perseguir leads recién llegados. | `conversation` |
| Origen | «Vino de un anuncio» = tiene `ad_attribution` en una conversación real; se acota a un anuncio (`source_id`) o campaña (`meta_ad.campaign_id`). «No vino de un anuncio» = sin esa fila. | `ad_attribution`, `meta_ad` |
| Servicio que ya recibió | `service_sale_item` / `service_sale` con ese servicio **u oferta**, o cita `realizada` con él. | ventas, `booking` |
| Servicio de interés | El servicio u oferta del **anuncio** del que llegó (`ad_flow`) o de **cualquier cita** que pidió (aunque la cancelara). **No exige haberlo agendado.** | `ad_flow`, `booking` |

Servicios y ofertas son tablas distintas (`service`, `combo`); sus ids son únicos entre sí, así que un solo id se compara con
`service_id` **o** `combo_id` en todas las consultas.

## 2. Alcanzabilidad y motivos de exclusión

Reglas puras en `src/lib/segments/alcance.ts`. Cada contacto sale con **un solo** resultado (listo + vía, o un motivo), el
primero de este orden, así los motivos suman exactamente los excluidos:

1. `ignored` — número en `ignored_number` (misma regla de llaves que el agente).
2. `opted_out` — `opted_out_at`, **o cualquier otro registro de la misma persona** (teléfono/BSUID) de baja, aunque ese registro no entre en el segmento.
3. `test_only` — su único chat es del Laboratorio.
4. `unreachable` — sin chat real y sin teléfono (solo BSUID): no hay a dónde abrirle un chat.
5. `outside_window` — solo en «mensaje libre»: sin entrante en 24 h o sin chat. En «plantilla» (por defecto) **no se excluye**: se marca la vía.
6. `duplicate` — dos registros de la misma persona (llaves compartidas por unión-búsqueda); se queda el que tiene chat, luego teléfono, luego el más antiguo.

Vías de un contacto listo: `ventana` (escribió hace < 24 h), `plantilla` (fuera de 24 h), `abre_chat` (sin chat, con teléfono; el
motor ya sabe abrirlo con plantilla aprobada, ver `automation-reach.ts`). Ante un error leyendo ignorados o bajas, la vista
**falla** (no muestra «listo» por defecto).

Consulta (`src/server/segments/vista-previa.ts`): una lectura liviana de hasta **20 000** contactos (los filtros de negocio van
en SQL con `EXISTS`), alcanzabilidad en memoria, y el detalle (anuncio, cita, compra, interés) solo para la página mostrada
(≤100). Si se pasa del tope, `truncado: true` y la pantalla lo avisa. Todo por `scoped()`; las subconsultas llevan `organization_id`.

## 3. «Servicio de interés» — registro estructurado (Paso 2, hecho)

Tabla aditiva `contact_interest` (migración `0129`, prefijo `cin`). Una migración que solo CREA una tabla: no toca datos ni flujos.

```
contact_interest
  id, organization_id → organization (cascade), contact_id → contact (cascade)
  service_id → service (cascade) | combo_id → combo (cascade)   -- exactamente uno (CHECK)
  source: 'ad' | 'agent' | 'manual'
  source_ref: text null      -- source_id del anuncio, o id de la conversación
  first_seen_at, last_seen_at
  UNIQUE parcial (org, contacto, service_id, source) y (org, contacto, combo_id, source)  -- upsert idempotente
```

Cambio respecto de la propuesta del Paso 1 `[V]`: los destinos van en **cascade**, no `set null`, porque el CHECK exige un
destino y un interés sin destino no dice nada (los servicios se archivan con `deleted_at`, así que el historial normal
sigue). Los índices únicos son parciales porque un NULL nunca choca en un índice único.

**Única puerta de escritura:** `src/server/segments/contact-interest.ts` (`registrarInteres`, idempotente; valida con Zod
`registrarInteresSchema`, y el contacto y el destino deben ser de la organización; «Otro» y un servicio archivado no valen).
Los ganchos usan variantes que **nunca lanzan** (es contexto, no operación):

| Fuente | Dónde se alimenta | Regla |
|---|---|---|
| `ad` | `registrarAnuncioDeOrigen` (`attribution/store.ts`), solo si la atribución es nueva o reemplazada y con `ATRIBUCION` | el anuncio tiene un `ad_flow` **activo** con servicio u oferta; sin flujo no se inventa nada |
| `agent` | `ejecutarAccion` (`ai/pipeline.ts`) | el modelo nombró un `itemId` del índice de ESE turno en `send_media`, `offer_slots` o `book_slot` (no al mover una cita); nunca en el Laboratorio (`is_test`) |
| `manual` | `marcarInteresManual` / `quitarInteresManual` | listo para UI/API; solo se puede quitar lo manual |

**En Segmentos:** «Le interesó X» = registro estructurado **o** el anuncio de origen con `ad_flow` (también los de antes del
registro) **o** cualquier cita que pidió, aunque la cancelara `[I]`: las citas canceladas siguen contando como respaldo mientras
convivan las fuentes. La vista previa muestra de dónde sale: «Barba (cita, conversación), Combo Fresh (anuncio)».
La pantalla sigue siendo de solo lectura.

Pendiente de decidir: ¿la cita cancelada deja de contar cuando el registro estructurado ya lleve tiempo capturando? Hoy cuenta.
Lo anterior al Paso 2 no se rellena: el interés de un anuncio con flujo ya se deriva de `ad_attribution` ⨝ `ad_flow`, y lo que se
habló por chat antes no tiene fuente confiable.

## 4. Consentimiento: seguimiento vs. promoción (Paso 3, hecho)

Una campaña declara su **propósito**: `seguimiento` (utilidad: retomar a quien ya tiene relación con el negocio) o `promocion`
(marketing: una oferta abierta). Regla `[V]`:

| | Seguimiento | Promoción |
|---|---|---|
| Permiso `whatsapp_consent_at` | no se exige (registrar al cliente ya cuenta, decisión del negocio); se puede exigir con `require_consent` | **siempre** |
| Plantilla de Marketing | rechazada (`marketing_template`, 422): Meta la trata y cobra como promoción | permitida |
| Siempre, en ambas | baja (`optedOutAt`), números ignorados, solo chats reales (nunca `is_test`), 24 h / plantilla aprobada, tope de 6 por 24 h, monedas | igual |

El permiso se registra en la ficha del contacto (`PATCH /api/contacts/[id] {whatsappConsent: "presencial"|"formulario"|"mensaje"|"otro"|null}`,
solo dueño/administrador). Quien no lo tiene queda excluido con el motivo «Sin permiso para promociones» (`no_consent`, entre
`unreachable` y `outside_window`). Una persona registrada dos veces acepta por cualquiera de sus registros. Se evalúa **dos veces**:
al crear la audiencia y de nuevo al enviar cada lote.

## 5. Campañas (Paso 3, hecho)

Tablas `segment_campaign` (`scp`) y `segment_campaign_recipient` (`scr`), migración `0130`. La campaña guarda una **foto** de los
filtros y de la audiencia; los destinatarios (también los excluidos, con su motivo) quedan persistidos.

- Estados de campaña: `borrador → programada | en_curso ⇄ pausada → completada | cancelada` (`siguienteEstado`, pura).
- Estados de destinatario: `pendiente → encolado → enviado | omitido | fallido`, y `convertido` (agendó o compró después, hasta 30 días).
- **No hay camino de envío nuevo**: cada contacto arranca el flujo MANUAL elegido con `enqueueFirstStep` (llave
  `segment_campaign:<id>`, contexto `{source, campaignId, purpose, serviceName|comboName}`), así que el motor aplica baja, ventana,
  plantilla, tope y monedas al enviar. `{{servicio}}` se llena con el filtro «Le interesó».
- **Ritmo**: `batch_size` por tanda cada `interval_seconds`; el lote se reclama con un `UPDATE … WHERE next_batch_at <= now`
  (una sola instancia gana). Tope `max_recipients` (el resto, omitido «por el tope»).
- **Reclamar → encolar → soltar si falla**: `pendiente → encolado` ANTES de encolar; si falla vuelve a `pendiente` (3 intentos, luego
  `fallido`); la llave del `run` hace idempotente el segundo seguro.
- **Revalidar al enviar** (`decidirEnvio`): baja, ignorados, permiso, chat, ventana, flujo que abre chat, y **enfriamiento** (otra
  campaña le escribió en los últimos 7 días → `recent_campaign`).
- **Pausar**: retira de la cola lo que no salió y borra su `run` cancelado (para reencolar sin duplicar al reanudar); lo ya enviado no se
  toca. **Cancelar**: igual y deja lo restante omitido. Una tarea en vuelo termina y se concilia después.
- **Conciliar** (`conciliarCampana`, en cada barrido): lee la cola → enviado / omitido (`opted_out`, `rate_limit`, `no_credit`…) /
  fallido. **Autopausa** si ≥10 resueltos y ≥50 % fallaron, o si el flujo se apaga; avisa en la campanita. Al terminar, también.
- Barrido: `tickCampanas` cada 30 s (`startCampaignScheduler`, tras `AUTOMATIONS`).
- API `/api/segmentos/campanas` (GET/POST), `/opciones`, `/[id]`, `/[id]/destinatarios`, `/[id]/accion` (lanzar|pausar|reanudar|cancelar).
- UI: `/automatizaciones/segmentos` sigue siendo la vista previa (crear = guardar un **borrador**); `/automatizaciones/segmentos/campanas`
  lista, estado, contadores y Lanzar/Pausar/Reanudar/Cancelar.

## 6. Equidad de cola y reacción a Meta (Paso 4, hecho)

- **Equidad** (`claimDue`, `src/server/automation/queue.ts`): lo vencido se numera DENTRO de cada organización (la más antigua = 1) y se
  toma por ese número y luego por antigüedad. Una organización con miles de tareas (una campaña) cede turno: la primera de cada negocio
  sale antes que la segunda de cualquiera. Con una sola organización el orden es el de siempre. El candado `FOR UPDATE SKIP LOCKED` va
  en la sentencia exterior (no se admite junto a una función de ventana) y la elegibilidad se repite ahí.
- **Barrido** (`tickCampanas`): lo vencido primero (`next_batch_at` más viejo antes); las pausadas y terminadas se concilian cada 5 min,
  en orden aleatorio, no en cada pasada de 30 s.
- **Meta** (`reaccionAMeta`, `leerSenalesMeta`): el código viaja en el texto del error («(Meta NNN)», `classifyError`) y se cuentan, en la
  última hora y solo de ESTA campaña, los rechazos inmediatos (tarea de la cola) y los posteriores (mensaje `failed` por el webhook).

  | Código | Qué es | Reacción |
  |---|---|---|
  | 130429 | demasiados mensajes por segundo | se reintenta con espera (ahora recuperable); con uno en 10 min el próximo lote espera ≥10 min (o el intervalo, si es mayor) y avisa; 5 en la hora → pausa |
  | 131048 | límite de spam del número | con uno se pausa sola y avisa |
  | 131049 | Meta limita el marketing a esa persona | esa persona queda `omitido:meta_marketing_limit` (no es fallo); 3 en la hora → pausa |

  Pausa con motivo `meta_<código>` (se ve en la pantalla y en la campanita). Si Meta sigue reportando dentro de la hora, reanudar la
  vuelve a pausar: hay que esperar.

## 7. Siguientes pasos

- Pendiente de producto: pantalla para registrar el permiso de WhatsApp en la ficha del contacto (hoy solo la API) y en importaciones.
- Un 131049 que llega por el webhook deja al destinatario como `enviado` (el motor ya lo dio por enviado); solo cuenta para la pausa.
- Recorrido en navegador / E2E de las pantallas de los Pasos 1–4.
