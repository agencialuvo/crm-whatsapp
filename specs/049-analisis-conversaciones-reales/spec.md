# 049 — Análisis de conversaciones reales para mejorar al Agente

**Estado:** implementado · **Bandera:** `ANALISIS_CONVERSACIONES` (apagada por defecto) · **Migraciones:** 0112 (tablas) y 0118 (versionado de propuestas)

> Evolución en 6 pasos sobre la primera versión: (1) números ignorados excluidos, (2) parámetros elegibles con topes
> duros, (3) fuente alterna de chats exportados, (4) propuestas de prompt con aplicar/revertir, (5) panel completo en el
> Laboratorio, (6) cierre (esta documentación + verificación). Las secciones de abajo describen el estado final.

## Qué es

Una función **bajo demanda** (Laboratorio → «Analizar conversaciones») que lee una **muestra** de chats reales de
WhatsApp, los **anonimiza** y le pide al proveedor de IA del negocio que:

1. describa **cómo atiende el equipo** (tratamiento, tono, saludos y despedidas, giros frecuentes);
2. describa **cómo cierran una cita** (cuántos mensajes hasta proponer horario, si ofrecen horarios concretos, qué
   datos piden, cómo confirman) y en qué se diferencia del agente actual;
3. cuente **fricciones y abandonos** (precio, disponibilidad, preguntas sin respuesta, esperas largas, objeciones);
4. proponga **mejoras en forma de BORRADOR** para el agente. **Nunca se aplica nada solo.**

## Decisiones de producto (confirmadas)

| # | Decisión |
|---|---|
| 1 | Aviso claro en la UI y **confirmación explícita en cada corrida** (`confirmar: true`); bandera de despliegue apagada por defecto. |
| 2 | «Equipo» = `operator` + `manual` (eco del teléfono); se excluyen automatizaciones, plantillas e IA. Análisis **agregado**, sin ranking por persona. |
| 3 | **Parámetros elegibles con topes duros** (Paso 2, ver abajo). Por defecto: 90 días, 40 conversaciones, 120 mensajes por chat, los 4 estratos (cita, traspaso, abandono, larga). |
| 4 | Uso medido bajo `credit_usage.service = 'ai_analysis'`; **no se cobra ni se bloquea** por monedas. |
| 5 | Se aplican con un clic (tras confirmar) y **se pueden revertir**: P/R de la base de conocimiento (con su tope), tono, saludo y —Paso 4— instrucciones, calificación, objeciones y contexto. Reglas de escalado y de agenda: texto revisable, se marcan «revisada». |
| 6 | Casos del Laboratorio a partir de chats reales: **pospuesto**. |
| 7 | Se analiza en el idioma del chat; resultados y propuestas en español. |
| 8 | Solo **WhatsApp** por la **Cloud API oficial**: ni QR ni conectores no oficiales. Un chat exportado a mano (.txt/.zip) es otra FUENTE del mismo análisis, no otro canal. |
| 9 | **Los chats nunca se guardan** (ni los de la base ni los exportados): viven en memoria lo que dura la corrida. |
| 10 | Un **número ignorado** (`ignored_number`) jamás entra al análisis, ni se cuenta como candidato. |

## Arquitectura

```
POST /api/analisis-conversaciones {confirmar:true, parametros?}        (fuente: chats de Vocero)
POST /api/analisis-conversaciones/exportacion (multipart, modo=analizar) (fuente: .txt/.zip)
  └─ crearCorrida (IA activa, ≤3 por 24 h, una corrida activa por organización)
       └─ ejecutarAnalisis (in-process, 15 min máx.)
            1. FuenteChats.listar(): candidatas (sin ignorados) → muestra estratificada y determinista (semilla = id de la corrida)
            2. MAPA: una llamada barata (modelo del juez, maxTokens 700) por conversación, 3 en paralelo
            3. el CÓDIGO agrega (conteos, fricciones, estilo, cierre)
            4. INFORME: una llamada con el agregado + configuración actual (nunca los chats) → propuestas
```

- **Muestreo** (`muestreo.ts`, puro): elegible = WhatsApp real (`is_test = false`) con ≥1 mensaje del cliente y ≥1 del
  equipo. Estrato por prioridad: cita > traspaso > abandono (último mensaje nuestro sin respuesta ≥ 24 h) > larga
  (≥ 20 mensajes). Reparto por rondas entre estratos; orden por hash con semilla; solo cuentan los estratos pedidos.
- **Hilo compacto** (`compactar.ts`): cada mensaje etiquetado (`Cliente`/`Equipo`/`IA`/`Automático`), contenido de
  automatizaciones y plantillas **no se manda**, 300 caracteres por mensaje, ~7 500 por hilo (principio y final),
  huecos largos anotados («tras 5 h»).
- **Anonimización** (`anonimizar.ts`): correos, enlaces, teléfonos y números largos, `@usuarios`, códigos y el nombre del
  contacto. Se repite sobre lo que devuelve el modelo.
- **Texto de terceros = dato**: aplanado (sin `{}<>` ni comillas invertidas) y entre `<<<DATOS … DATOS>>>`; los prompts
  prohíben obedecerlo o repetir datos personales.
- **Estimación previa** (`GET /estimacion`, mismos parámetros que la corrida): conversaciones por estrato, **excluidas
  por números ignorados** y tokens aproximados contra el tope, sin llamar al modelo. Comparte `armarMuestra` con la
  corrida, así que **lo estimado es lo que se corre**.
- **Fallo del proveedor**: la conversación se omite; con menos de 5 analizadas la corrida termina `pocas_conversaciones`
  (y si ya no alcanzan para empezar, ni se llama al modelo). Si el informe no se redacta, se muestran los datos medidos.

### Paso 1 — números ignorados

Antes de muestrear se descartan los chats cuyo contacto coincide con `ignored_number` (`isIgnoredByKeys` /
`ignoredKeySet` en `src/lib/ignored-number.ts`, la misma comparación que usa el agente). El recuento sale como
`excluidasIgnoradas` en la estimación y en `run.strata` (la pantalla lo muestra). En una exportación sin número visible
en el nombre del archivo no se puede comparar: se avisa («sin número verificable») en vez de suponerlo.

### Paso 2 — parámetros con topes duros

`parametros.ts` (puro, compartido cliente/servidor): `chats` ∈ {10, 15, 20, 30, 40, 50} (tope duro
`ANALISIS_MAX_CONVERSACIONES = 50`), `mensajesPorChat` ∈ {30, 50, 80, 120}, `ventanaDias` 30–180 (entero), `estratos`
(≥1 de los 4). Esquema **estricto** (`parametrosAnalisisSchema`): una clave desconocida o un valor fuera de rango es
`422 parametros_invalidos`; nada se «acerca» solo. Lo omitido toma el valor por defecto. Lo guardado en `run.params`
se vuelve a validar al correr (una corrida vieja con otras claves cae a los valores por defecto). Tope de tokens de
entrada/salida: `ANALISIS_TOPE_TOKENS_ENTRADA/SALIDA`; el informe pasó a 6 000 tokens (`ANALISIS_MAX_TOKENS_INFORME`).

### Paso 3 — fuente alterna: chats exportados (.txt / .zip)

`fuentes.ts` define `FuenteChats` (`fuenteBase` = la base de Vocero, `fuenteExportacion` = archivos subidos). El resto
del corredor no sabe de dónde vienen los chats.

- Lector **en memoria** (`exportacion.ts` puro + `src/server/conversation-analysis/{exportacion,zip,fuente-exportacion}.ts`):
  entiende «Exportar chat» de Android e iOS (horas 12/24 h, varias líneas, líneas del sistema descartadas).
  **Sin disco, sin red, sin guardar**; la subida vive solo lo que dura la corrida.
- Límites (`EXPORTACION_LIMITES`, no negociables): 50 archivos por subida, 8 MB por .txt, 25 MB por .zip, 40 MB en
  total; de un .zip solo se leen hasta 50 .txt (2 000 entradas examinadas, multimedia nunca se descomprime), 8 MB por
  .txt descomprimido, 32 MB descomprimidos en total, razón máxima de descompresión 100×, 50 000 mensajes por chat.
- Se rechazan con motivo (por archivo) los grupos, lo que no es un chat exportado, lo ilegible y lo que excede
  límites. Un chat que el usuario nombra en «Chats a dejar fuera» se omite.
- Un chat exportado **solo puede entrar en los estratos «abandono» y «larga»**: no trae citas ni traspasos.
- La corrida desde archivos falla con `fuente_no_disponible` si su fuente en memoria ya no existe (p. ej. tras un
  reinicio): hay que volver a subir.
- Ruta `POST /api/analisis-conversaciones/exportacion` (`multipart/form-data`: `archivos`, `equipo`, `excluir`,
  `parametros`, `modo = estimar | analizar`; `analizar` exige `confirmar=true`).

### Paso 4 — propuestas de prompt, versionado y reversión

Tipos nuevos además de `kb_qa`, `tono`, `saludo`: **`instrucciones`** (reescritura de `agent_profile.instructions`) y
los bloques **`calificacion`**, **`objeciones`**, **`contexto`**, que se insertan en las instrucciones bajo un título
fijo (`## Preguntas de calificación`, `## Manejo de objeciones`, `## Contexto de la conversación`; `bloques.ts`, puro:
un bloque existente se reemplaza y el resto del texto no se toca). `regla_escalado` y `regla_agenda` siguen siendo solo
«revisada». Aplicables: `PROPUESTAS_APLICABLES`.

- **Aplicar** es una transacción: reclama la propuesta (`proposed` → `applied`), bloquea `agent_profile` (`FOR UPDATE`)
  y guarda `applied_snapshot {campo, anterior, aplicado}` (migración 0118).
- **Revertir** (`POST /api/analisis-conversaciones/propuestas/[id]/revertir`): solo si el campo sigue valiendo lo que se
  aplicó; si alguien lo cambió después → `409 cambio_posterior` y no se toca nada. Estado `reverted`, con
  `reverted_by` y `reverted_at`. Si se aplicaron varios bloques, se revierten **en orden inverso**.
- **Comparación** (`comparacion {actual, propuesto, diff, baseCambio?, revertible?}`, calculada al leer la corrida):
  el diff entre el valor vigente y el propuesto; `baseCambio` avisa que las instrucciones cambiaron desde que se
  redactó el borrador.
- Guardas: un borrador no puede introducir correos, enlaces ni números largos que las instrucciones actuales no
  tuvieran (`traeDatosNuevos`), y el resultado respeta el tope `MAX_INSTRUCCIONES_PERFIL` = 8 000 (el mismo de
  `PATCH /api/agent/profile`).

### Paso 5 — panel en el Laboratorio

`src/components/lab/`: `analisis-conversaciones-client.tsx` (orquestador: lista de corridas, sondeo cada 3 s,
resultado), `analisis-lanzador.tsx` (fuente, parámetros, estimación, archivos exportados, confirmación y lanzamiento),
`analisis-propuestas.tsx` (borradores, diff, aplicar y revertir), `analisis-tipos.ts`, y la lógica pura de
presentación en `src/lib/conversation-analysis/ui.ts` (probada: lo que el panel da por válido lo acepta el esquema del
servidor). Sin `<select>` (chips/radios/casillas/numérico). La estimación se recalcula sola (con la base) o con un
botón (con archivos, que hay que volver a subir; si cambia algo, la estimación vieja bloquea el análisis). Aplicar y
revertir piden confirmación; el texto propuesto es editable y el diff se recalcula mientras se escribe. Usable en
móvil (objetivos táctiles ≥ 40 px, sin desbordes horizontales). La pantalla nunca muestra texto de chats.

## Datos

- `conversation_analysis_run`: estado, parámetros (semilla incluida), conteos, tokens, `report` (agregados + texto
  redactado, `strata.excluidasIgnoradas`, fuente), `expires_at` (90 días). Índice parcial único: **una corrida
  `running` por organización**.
- `conversation_analysis_proposal`: `kind`, `title`, `reason`, `evidence_count`, `payload`, `status`
  (`proposed|applied|reviewed|dismissed|reverted`), `decided_by`/`decided_at`, y (0118) `applied_snapshot jsonb`,
  `reverted_by`, `reverted_at`.
- **Nunca se guardan copias de los chats.** Se limpian las corridas caducadas y las perdidas (`interrumpida`) en cada uso.

## Seguridad y privacidad

- Todas las rutas: 404 sin la bandera; solo dueño/administrador (`canConfigure`) → 403.
- Todo por `scoped()`; el `organizationId` sale de la sesión. Una corrida solo lee su organización.
- La llave del proveedor se usa como siempre (nunca llega al cliente ni a los logs); los logs no llevan texto de chats.
- Aplicar y revertir son atómicos y únicos (una propuesta se decide una vez; si aplicar falla, vuelve a `proposed`).
- Un archivo exportado se trata como dato no confiable: validación de tamaño y formato, anti «zip bomb», sin escribir
  a disco y sin conservarlo.
- Los prompts piden **parafrasear** o usar marcadores (`[nombre]`, `[número]`) en lugar de citar datos personales, y la
  anonimización se repite sobre lo que devuelve el modelo.

## Archivos

- Puro: `src/lib/conversation-analysis/{config,parametros,anonimizar,compactar,muestreo,exportacion,esquemas,agregar,prompts,bloques,ui}.ts`
- Servidor: `src/server/conversation-analysis/{flag,guard,seleccion,fuentes,fuente-exportacion,exportacion,zip,runner,queries,propuestas}.ts`
  (+ `src/server/ai/ignored.ts` y `src/lib/ignored-number.ts` para los ignorados)
- Rutas: `src/app/api/analisis-conversaciones/{route,estimacion/route,exportacion/route,[id]/route,propuestas/[id]/route,propuestas/[id]/revertir/route}.ts`
- UI: `src/app/(app)/laboratorio/analisis/page.tsx` y `src/components/lab/{analisis-conversaciones-client,analisis-lanzador,analisis-propuestas,analisis-tipos}`
  (enlace desde `lab-client.tsx` solo con la bandera)
- Datos: `src/lib/db/schema.ts`, `drizzle/0112_conversation_analysis.sql`, `drizzle/0118_analysis_proposal_versions.sql`;
  servicio `ai_analysis` en `src/lib/credits.ts`
- Pruebas: `conversation-analysis.test.ts` (puras), `conversation-analysis-{route,exportacion,exportacion-route,propuestas,ui}.test.ts`,
  `ignored-number.test.ts`, `conversation-analysis-live.test.ts` (Postgres real: `pnpm test:db`)

## Limitaciones conocidas

- Una subida de archivos se vuelve a mandar en cada estimación y en el análisis (no se guarda nada entre medias).
- En un chat exportado, las líneas del sistema pueden contarse como un tercer autor si el formato es atípico; el campo
  «Nombre del negocio en el chat» resuelve quién es el equipo.
- La fecha de un export con formato `12/03` es ambigua: se asume día/mes y se marca `fechaAmbigua`.
- Revertir en desorden varias propuestas del mismo campo da `409 cambio_posterior` (es lo esperado: revertir en orden inverso).
- La prueba piloto con un negocio real y un proveedor de IA real está pendiente.

## Fuera de alcance (versión posterior)

Casos del Laboratorio desde chats reales · otros canales · cobro en monedas · reanudar una corrida interrumpida (hoy se
lanza otra) · métricas de uso.
