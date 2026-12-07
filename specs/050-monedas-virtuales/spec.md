# 050 — Monedas virtuales (IA y WhatsApp)

**Estado:** implementado (pasos 1–5.5 en noviembre de 2026) · cierre en curso (diciembre de 2026: tarifas, cuota por plan, indicador de cabecera y recarga manual) · **Banderas:** `CREDITS` (apagada por defecto), `CULQI` + `NEXT_PUBLIC_CULQI` (apagadas por defecto) · **Migraciones:** 0089, 0090

> **Documento escrito después de implementar** (los pasos 1–5.5 se programaron antes de existir esta spec): es
> documentación del estado real, no el diseño original. Lo que se decidió al cerrar (diciembre de 2026) va marcado.

## Qué es

Una **bolsa de monedas por organización** que mide y, cuando se active, cobra lo que de verdad cuesta operar el
sistema: los turnos del agente de IA con la llave de la plataforma y las plantillas de WhatsApp. Cada plan trae una
**cuota mensual** que vence al cerrar el periodo; las **recargas** (compradas con Culqi) se suman aparte y no vencen.

1 moneda = **100 unidades**. Todo se guarda en unidades enteras (un turno de IA puede costar fracciones de moneda sin
decimales ni errores de redondeo).

## Decisiones de producto (confirmadas)

| # | Decisión |
|---|---|
| 1 | Tarifas y cuotas **provisionales** para calibrar en modo sombra: turno del agente **1 moneda**; plantilla **marketing 3**, **utility / authentication / other 1** cada una; cuota **Demo 200 · Emprendedor 1.000 · Pro 3.500 · Enterprise sin tope**. |
| 2 | **Se cobra solo** el turno del agente (llave de la plataforma, respuesta válida) y la plantilla de WhatsApp **aceptada por Meta**. El clasificador de intención, el análisis 049, el Laboratorio y demás usos de IA **solo se miden** (`credit_usage`). |
| 3 | **Sin cobro:** mensajes libres (dentro de las 24 h), adjuntos, ubicaciones, otros canales y el uso con **llave propia** de la organización (`source: "org"`, BYOK): se miden, no cuestan. |
| 4 | **Orden de salida:** modo sombra primero (`CREDITS=on`, `cut_enabled=false`), calibrar con el reporte, y luego activar el corte **organización por organización**. |
| 5 | Renombrar `credit_topup.mp_payment_id` (hoy guarda el id de la orden de Culqi) queda como **deuda conocida**. |

## Cómo funciona

```
CREDITS apagada ─▶ nada se mide, nada se descuenta, no se toca la base (lo normal)
CREDITS=on, cut_enabled=false ─▶ MODO SOMBRA: mide y lleva la cuenta; anota `wouldCut`; no bloquea a nadie
CREDITS=on, cut_enabled=true  ─▶ CORTE: sin saldo el agente calla y las plantillas no salen (402 no_credit)
```

- **Libro (`credit_ledger`)**: la verdad. Inmutable (solo se agregan filas), idempotente por
  `(organización, clave)`. `credit_account` es una **caché** de saldos que se concilia contra el libro cada día.
- **Puerta única** (`src/server/credits/`): nadie más escribe las tablas `credit_*`; cada operación que mueve saldo
  bloquea la cuenta (`FOR UPDATE`) dentro de una transacción. Lo vigila `credits-guard.test.ts`.
- **Saldo en dos bolsas**: primero se gasta la cuota del plan y luego las recargas. Un gasto **ya hecho** (la IA ya
  contestó, Meta ya aceptó el mensaje) siempre se registra, aunque deje las recargas en negativo: el corte es una
  decisión **antes** de gastar, nunca después.
- **IA** (`src/server/ai/metering.ts`): pre-chequeo antes del modelo; con corte y sin saldo el turno **calla** (sin
  traspaso, sin acuse, sin mensaje al cliente) y cuenta como leído. Cobro tras una respuesta válida, idempotente por
  `ai:<conversación>:<último entrante>`. `/api/bot/messages` responde `409 ai_paused`.
- **WhatsApp** (`src/server/inbox/metering.ts`): el corte va **antes** de crear la fila (`SendError no_credit`, 402);
  el cobro va **después** de que Meta acepta (idempotente por `wa:<id del mensaje>`). Las automatizaciones retienen el
  envío y reintentan cada hora, y lo descartan pasado un par de días.
- **Cuota por plan** (`src/server/saas/credits-sync.ts`): sigue a la suscripción (barrido horario y primera consulta
  de un consumo). Un cambio de plan a mitad de periodo ajusta hacia arriba la diferencia. La cuota de un periodo
  cerrado vence; las recargas no.
- **Avisos** (`src/server/notifications/credit-alerts.ts`): al 80 % de la cuota, al agotarla y al llegar a cero; uno
  por organización, periodo y umbral (campanita y correo a dueños y administradores).
- **Recargas con Culqi** (`src/server/billing/credit-topup.ts`): las monedas se abonan **solo** tras consultar la orden
  a Culqi con la llave secreta y comprobar que está pagada y que referencia, monto y moneda coinciden. El webhook es
  un timbre (token en la URL, comparado en tiempo constante). Barrido de compras abiertas, reembolso desde Super Admin
  y reembolso detectado desde el panel de Culqi; todo idempotente.
- **Conciliación** (`reconcileCredits`): un descuadre se registra como error; solo se repara si se pide (`repair`).

## Super Admin → Monedas

Reporte de calibración (consumo por organización y servicio, `wouldCut`), ajuste manual, corte por organización,
conciliación, catálogo de paquetes y reembolsos. **Cierre de diciembre de 2026:**

- **Tarifas** (`/api/super-admin/credits/rates`): ver el historial (vigente, programadas, anteriores) y **agregar una
  versión** por clave. Nunca se edita una fila: el historial queda. Solo se versiona el precio (servicio, categoría y
  unidad salen de `DEFAULT_RATES`); monedas con 2 decimales, **0 = solo medido**, máximo 1.000; motivo obligatorio;
  inicio inmediato o programado (no pasado, ≤ 1 año). Cada cambio escribe su fila en la auditoría **dentro de la
  misma transacción**. El precio rige ya en el proceso que lo guardó y en ≤ 30 s en los demás (caché de tarifas).
- **Cuota mensual por plan** (`/api/super-admin/credits/plans`, `PATCH …/[planId]`): `plan.features.monthlyCoins`,
  en monedas o sin tope (`-1`). Rige desde el **próximo periodo** de cada organización: lo ya concedido en el periodo
  en curso no se reescribe (un cambio de plan sí ajusta hacia arriba). También con auditoría en la misma transacción.
- Ambas pasan por `src/server/credits/pricing-admin.ts` (única puerta de estas dos acciones y escritor de
  `plan.features.monthlyCoins` fuera del seed) y por `src/server/super-admin/credits.ts`.

## Indicador de la cabecera y recarga manual (diciembre de 2026)

Se trabaja **sin Culqi** (`CULQI` apagado): las monedas se asignan a mano desde Super Admin → Monedas → Ajuste, y la
IA corre con la llave del entorno (`OPENROUTER_API_TOKEN`, `source: "env"`). Para que no haya callejones:

- **Indicador** (`src/components/credits/credits-badge.tsx`, montado por `src/components/header-tools.tsx`): ícono +
  cantidad, **justo antes de la campanita**, en las 4 pantallas que ya la traían (Ajustes, Citas, Contactos, Negocio).
  Lo pide a `GET /api/credits/balance` (una sola lectura de la caché `credit_account`; la organización sale de la
  sesión; refresco cada 60 s y al volver a la pestaña). Reglas puras en `src/lib/credits-badge.ts` (`badgeView`):
  `CREDITS` apagada → no se pinta · sin cuenta → «—» · sin tope → «∞» · saldo normal → cantidad redondeada (exacta con
  2 decimales en el tooltip) · **modo sombra: siempre neutro** · con corte activo: **rojo** en 0 y **ámbar** por debajo
  de 10 turnos del agente. Lo ven todos los roles; **solo quien configura** (`canConfigure`, lo decide el servidor)
  tiene enlace a `/ajustes/monedas`; el resto lo ve sin enlace y con «Consulta a quien administra tu cuenta».
- **`avisoMonedasDe`** (corre en cada navegación) sale temprano con una sola lectura cuando no hay cuenta, el corte
  está apagado (sombra) o el plan no tiene tope: ya no arma el resumen completo para no mostrar nada.
- **Recarga manual** (`CULQI` apagado): Ajustes → Monedas oculta el teléfono de Culqi y los botones de compra, muestra
  los paquetes solo como **referencia** y un bloque «Recarga manual» con un botón a `CREDITS_CONTACT_URL` (https, http
  o `mailto:`; cualquier otro valor se descarta). Sin esa variable, la indicación de pedirla a quien administra. Las
  copias de la franja, de los avisos de saldo, del 402 `no_credit` y de «sin cuenta» ya no mandan a un botón que no
  existe: dicen «pide una recarga a quien administra tu cuenta o espera la renovación de tu plan».
- **Ajustes → IA** aclara quién paga: con la llave de la plataforma cada respuesta del agente gasta monedas; con una
  llave propia de la organización no (se mide). Las plantillas de WhatsApp siempre las usan.
- **Asignación manual (Super Admin)**: el ajuste crea la cuenta si la organización aún no la tenía (lo hace el candado
  de la cuenta), funciona en las dos bolsas (**Recargas** no vencen: es la recomendada para asignar a mano; **Cuota del
  plan** no puede quedar en negativo) y es idempotente por su `requestId`. Un hueco corregido: el botón de corte con una
  organización sin cuenta no hacía nada y ahora queda desactivado con su motivo, y el ajuste avisa que el primero crea
  la cuenta.

## Seguridad y privacidad

- Todo el panel: solo Super Admin con 2FA (401 / 404 / 403). Lo que ve el cliente es **solo lectura** y de **su**
  organización.
- Las llaves de Culqi viven únicamente en `src/lib/culqi/` y nunca llegan al navegador ni a los logs; la pública solo
  se usa en el checkout. `NEXT_PUBLIC_CULQI` es un **build arg** (el `Dockerfile` lo declara): sin él la política de
  seguridad no deja abrir el checkout.
- Ante un fallo propio (base caída, sin tarifa) **nunca se corta** a un cliente: se mide y se deja pasar.

## Archivos

- Puro: `src/lib/credits.ts` (unidades, decisión de corte, tarifas, claves de idempotencia, límites), `src/lib/credits-badge.ts`
  (indicador y recarga manual),
  `src/lib/super-admin-credits.ts` (contratos del panel), `src/lib/credits-topup-ui.ts`, `src/lib/culqi/{client,config,webhook}.ts`
- Puerta: `src/server/credits/{ledger,usage,pricing,catalog,packs,queries,reconcile,report,pricing-admin,internal,flag}.ts`
- Flujo: `src/server/ai/metering.ts`, `src/server/inbox/metering.ts`, `src/server/saas/credits-{sync,summary}.ts`,
  `src/server/notifications/credit-alerts.ts`, `src/server/billing/credit-topup.ts`
- Rutas: `src/app/api/credits/**` (incluye `balance`), `src/app/api/webhooks/culqi`, `src/app/api/super-admin/credits/**`
- UI: `src/app/(app)/ajustes/monedas`, `src/components/credits/` (incluye `credits-badge.tsx`), `src/components/header-tools.tsx`,
  `src/components/avisos/aviso-monedas.tsx`,
  `src/components/super-admin/{credits-panel,credit-packs-panel,credit-pricing-panel}.tsx`
- Datos: `drizzle/0089_monedas_base.sql`, `drizzle/0090_monedas_culqi.sql`
- Pruebas: `credits-*.test.ts` (unitarias) y `credits-*-live.test.ts` (Postgres real, `pnpm test:db`)

## Plan de salida

1. **Modo sombra**: `CREDITS=on` (runtime) sin activar el corte en ninguna organización. 1–2 semanas con clientes reales.
2. **Calibrar** con el reporte de Super Admin → Monedas (consumo real, `wouldCut`) y ajustar tarifas y cuotas en el panel.
3. **Culqi en sandbox**: `CULQI=on`, `CULQI_SECRET_KEY`, `CULQI_PUBLIC_KEY`, `CULQI_WEBHOOK_SECRET` (runtime) y
   `NEXT_PUBLIC_CULQI=on` como **variable de build**; registrar el webhook
   `{APP_BASE_URL}/api/webhooks/culqi?token=<secreto>` (eventos `order.status.changed` y `refund.creation.succeeded`).
   Comprar y reembolsar con llaves de pruebas; para producción, llaves **nuevas** (`pk_live_` / `sk_live_`). Mientras tanto, la recarga es manual (sección anterior).
4. **Corte gradual**: primero una organización propia de prueba, luego las demás, de una en una.

## Deuda conocida y fuera de alcance

- La recarga manual no tiene «solicitud» dentro de la app (tabla, estado, aviso al Super Admin): hoy se pide por el
  contacto configurado y se asigna a mano. Es la siguiente etapa si el volumen lo pide.
- Con `CREDITS` recién encendida, el indicador muestra «—» hasta que el barrido horario (o el primer consumo) crea la
  cuenta de cada organización con suscripción; el ajuste manual la crea al instante.
- El indicador no se actualiza en tiempo real (sin evento de saldo): se refresca cada 60 s.

- `credit_topup.mp_payment_id` guarda el id de la orden de Culqi (nombre heredado de Mercado Pago).
- El resultado de la conciliación vive en memoria del proceso (se pierde al reiniciar) y un descuadre no crea aviso al
  Super Admin: solo se registra en el log.
- Una tarifa nueva tarda hasta 30 s en verse en los procesos que no la guardaron.
- No se cobra por token ni por otros usos de IA (clasificador, análisis, Laboratorio): solo se miden.
- El reporte de calibración existe pero **aún no se ha corrido con tráfico real**: las tarifas y cuotas siguen siendo
  las provisionales.
