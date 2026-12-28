# Guía de filtros desplegables (regla obligatoria)

**Todo filtro con desplegable usa `FilterSelect` dentro de `FilterBar`** (`src/components/ui/filter-select.tsx`),
con el estilo de la Tubería (Pipeline). Es el único patrón permitido, en cualquier módulo actual o futuro
(Panel, Bandeja, Pipeline, Caja, Citas, Clientes, Servicios, Gastos…).

Prohibido: `<select>` nativo, un `label` suelto + selector (estilo antiguo del Panel) y cualquier variante de
cápsula propia por vista. En una revisión de código se rechaza.

## Piezas

| Componente | Para qué |
|---|---|
| `FilterBar` | La barra: buscador primero y filtros en línea, `gap-2` uniforme. Muestra «Limpiar filtros» cuando `activeCount > 0` y hay `onClear`. |
| `FilterSearch` | El buscador de la barra (misma cápsula y altura `h-9`). Sin `value` es no controlado (para debounce sin perder el foco). |
| `FilterSelect` | Un filtro. Cápsula `rounded-lg h-9` (esquinas redondeadas, no totalmente redondas), chevron a la derecha, texto truncado. |

`FilterSelect` se apoya en `SearchSelect` (el único desplegable del sistema): la lista trae buscador interno,
se navega con ↑ ↓ / Enter / Escape y se pinta en el `body` (no la recorta ningún contenedor).

### Props de `FilterSelect`

- `options` (`{ value, label, group?, hint? }[]`), `value`, `onChange`.
- `defaultValue` (por defecto `""`): el valor de «sin filtrar». Si `value !== defaultValue` la cápsula se resalta
  (borde y fondo de marca) y aparece la «×» para quitar ese filtro.
- `placeholder`: texto corto sin filtrar («Todos», «Todas»…). También es la primera opción de la lista.
- `labelPrefix`: etiqueta compacta dentro de la cápsula («Profesional», «Canal»). Opcional.
- `ariaLabel`: **obligatorio** (no hay `label` visible). El `title` muestra el valor completo si se recorta.
- `searchable` (por defecto `true`): `false` solo para filtros de 2–3 opciones; el buscador sigue disponible para
  teclado, pero oculto.
- `clearable` (por defecto `true`), `disabled`, `loading` («Cargando…», bloquea el filtro).

### Ejemplo

```tsx
<FilterBar activeCount={(staffId ? 1 : 0) + (item ? 1 : 0)} onClear={resetFilters}>
  <FilterSearch placeholder="Buscar…" ariaLabel="Buscar" onChange={setQ} />
  <FilterSelect
    value={staffId}
    onChange={setStaffId}
    options={staff.map((m) => ({ value: m.id, label: m.name }))}
    labelPrefix="Profesional"
    placeholder="Todos"
    ariaLabel="Filtrar por profesional"
  />
</FilterBar>
```

## Estado, URL y consulta

El componente es controlado: el estado vive en quien lo usa (estado local, parámetros de la URL o ambos) y `onChange`
recibe el valor. No toca la consulta: cada vista sigue filtrando como antes.

## Estado de la migración

Migrados a `FilterSelect`: **Pipeline** (prioridad, etiqueta, servicio, canal), **Panel** (profesional, servicio),
**Clientes** (visitas, cumpleaños), **Gastos** (tipo), **Servicios** (activos/desactivados), **Contactos** (etapa),
**Bandeja** (etapa), **Resultados** (campaña, conjunto) y **Super Admin** (plan, estado).

Fuera de la regla (no son filtros de lista): «Atiende» en el panel de una cita (asigna profesional), el selector de
filas por página de las tablas, los campos de formularios y diálogos, y los grupos de chips de estado
(`role="group"`).

Una prueba (`tests/unit/regla-desplegables.test.ts`) falla si un `SearchSelect` suelto se usa como filtro
(`ariaLabel` que empieza por «Filtrar»/«Ver»).

Aún no existe multiselección (`FilterSelect` filtra un solo valor); si un módulo la necesita, se agrega aquí
sin cambiar la cápsula.
