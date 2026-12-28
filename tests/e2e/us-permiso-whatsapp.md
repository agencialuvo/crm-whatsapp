# Guion de verificación en navegador — permiso de WhatsApp, Segmentos y Campañas

Requisitos: app local viva (`pnpm dev`) con `AUTOMATIONS=on`, sesión de **dueño o administrador**, y una plantilla aprobada
y un flujo MANUAL encendido que abra con plantilla (para poder crear una campaña). No lances ninguna campaña real: basta
con crear el borrador. Usa solo un negocio de pruebas.

## 1. Ficha del contacto (Contactos → ⋯ → Editar)
1. Abre **Contactos**, edita un contacto. Debes ver «Aceptó recibir mensajes de WhatsApp» con «Sin permiso registrado».
2. Elige «En persona» y **Guardar**. Reabre la ficha: debe decir «Registrado: En persona, el <hoy>».
3. Cambia solo el nombre y guarda: la fecha del permiso NO cambia.
4. Elige «Sin permiso registrado», guarda y reabre: vuelve a vacío.
5. Entra con un **miembro** (no dueño/admin): el campo no aparece.

## 2. Importar contactos (Contactos → Importar)
1. Sube un CSV con `nombre,telefono` (teléfonos con código de país). Aparece la vista previa.
2. Debe verse «Ya aceptaron recibir mensajes de WhatsApp» (solo dueño/admin). Elige «Por formulario» e importa.
3. Resultado: «Se registró el permiso de WhatsApp de N». Abre uno: «Por formulario».
4. Vuelve a importar el mismo archivo con «En persona»: el permiso de los que ya lo tenían NO cambia.
5. Importa otro archivo sin elegir nada: ninguno queda con permiso.

## 3. `/automatizaciones/segmentos` (vista previa)
1. Aparece la nota «no envía ni guarda».
2. Marca «Ver solo a quien aceptó recibir mensajes de WhatsApp»: los de la importación (paso 2) quedan «listos»; los demás,
   «excluidos: No aceptó recibir promociones por WhatsApp».
3. «Crear campaña»: elige flujo, propósito «promoción», nombre → crea un **borrador** y te lleva a campañas.

## 4. `/automatizaciones/segmentos/campanas`
1. El borrador dice «todavía no se envió nada» y muestra contadores y la lista de destinatarios con motivos.
2. Prueba «Cancelar» (confirma el aviso). Estado «cancelada», sin tareas vivas.
3. (Opcional, solo en un negocio de pruebas con mocks) «Lanzar» → «en curso», pausa y reanuda; si se pausa sola por Meta se ve el motivo.
