# 049 — Análisis de conversaciones reales para mejorar al Agente

**Estado:** implementado (primera versión) · **Bandera:** `ANALISIS_CONVERSACIONES` (apagada por defecto) · **Migración:** 0112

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
| 3 | Parámetros **fijos**: ventana de 90 días, tope de 40 conversaciones, 4 estratos (cita, traspaso, abandono, larga). |
| 4 | Uso medido bajo `credit_usage.service = 'ai_analysis'`; **no se cobra ni se bloquea** por monedas. |
| 5 | Se aplican con un clic: **P/R de la base de conocimiento** (con su tope) y **tono/saludo**. Reglas de escalado y de agenda: texto revisable, se marcan «revisada». |
| 6 | Casos del Laboratorio a partir de chats reales: **pospuesto**. |
| 7 | Se analiza en el idioma del chat; resultados y propuestas en español. |
| 8 | Solo **WhatsApp**. |

## Arquitectura

```
POST /api/analisis-conversaciones {confirmar:true}
  └─ crearCorrida (IA activa, ≤3 por 24 h, una corrida activa por organización)
       └─ ejecutarAnalisis (in-process, 15 min máx.)
            1. SQL sin modelo: candidatas → muestra estratificada y determinista (semilla = id de la corrida)
            2. MAPA: una llamada barata (modelo del juez, maxTokens 700) por conversación, 3 en paralelo
            3. el CÓDIGO agrega (conteos, fricciones, estilo, cierre)
            4. INFORME: una llamada con el agregado + configuración actual (nunca los chats) → propuestas
```

- **Muestreo** (`src/lib/conversation-analysis/muestreo.ts`, puro): elegible = WhatsApp real (`is_test = false`) con ≥1
  mensaje del cliente y ≥1 del equipo. Estrato por prioridad: cita > traspaso > abandono (último mensaje nuestro sin
  respuesta ≥ 24 h) > larga (≥ 20 mensajes). Reparto por rondas entre estratos; orden por hash con semilla.
- **Hilo compacto** (`compactar.ts`): cada mensaje etiquetado (`Cliente`/`Equipo`/`IA`/`Automático`), contenido de
  automatizaciones y plantillas **no se manda**, 300 caracteres por mensaje, ~7 500 por hilo (principio y final),
  huecos largos anotados («tras 5 h»).
- **Anonimización** (`anonimizar.ts`): correos, enlaces, teléfonos y números largos, `@usuarios`, códigos y el nombre del
  contacto. Se repite sobre lo que devuelve el modelo.
- **Texto de terceros = dato**: aplanado (sin `{}<>` ni comillas invertidas) y entre `<<<DATOS … DATOS>>>`; los prompts
  prohíben obedecerlo o repetir datos personales.
- **Estimación previa** (`GET /estimacion`): conversaciones por estrato y tokens aproximados, sin llamar al modelo.
- **Fallo del proveedor**: la conversación se omite; con menos de 5 analizadas la corrida termina `pocas_conversaciones`
  (y si ya no alcanzan para empezar, ni se llama al modelo). Si el informe no se redacta, se muestran los datos medidos.

## Datos

- `conversation_analysis_run`: estado, parámetros (semilla), conteos, tokens, `report` (agregados + texto redactado),
  `expires_at` (90 días). Índice parcial único: **una corrida `running` por organización**.
- `conversation_analysis_proposal`: `kind`, `title`, `reason`, `evidence_count`, `payload`, `status`
  (`proposed|applied|reviewed|dismissed`), `decided_by`/`decided_at` (registro de quién decidió).
- **Nunca se guardan copias de los chats.** Se limpian las corridas caducadas y las perdidas (`interrumpida`) en cada uso.

## Seguridad y privacidad

- Todas las rutas: 404 sin la bandera; solo dueño/administrador (`canConfigure`) → 403.
- Todo por `scoped()`; el `organizationId` sale de la sesión. Una corrida solo lee su organización.
- La llave del proveedor se usa como siempre (nunca llega al cliente ni a los logs); los logs no llevan texto de chats.
- Aplicar es atómico y único (`proposed` → decidido): una propuesta se decide una vez; si aplicar falla, vuelve a `proposed`.

## Archivos

- Puro: `src/lib/conversation-analysis/{config,anonimizar,compactar,muestreo,esquemas,agregar,prompts}.ts`
- Servidor: `src/server/conversation-analysis/{flag,guard,seleccion,runner,queries,propuestas}.ts`
- Rutas: `src/app/api/analisis-conversaciones/{route,estimacion/route,[id]/route,propuestas/[id]/route}.ts`
- UI: `src/app/(app)/laboratorio/analisis/page.tsx`, `src/components/lab/analisis-conversaciones-client.tsx`
  (enlace desde `lab-client.tsx` solo con la bandera)
- Datos: `src/lib/db/schema.ts`, `drizzle/0112_conversation_analysis.sql`; servicio `ai_analysis` en `src/lib/credits.ts`
- Pruebas: `conversation-analysis.test.ts` (puras), `conversation-analysis-route.test.ts` (rutas),
  `conversation-analysis-live.test.ts` (Postgres real: `pnpm test:db`)

## Fuera de alcance (versión posterior)

Casos del Laboratorio desde chats reales · otros canales · parámetros elegibles · cobro en monedas · reanudar una corrida
interrumpida (hoy se lanza otra) · métricas de uso.
