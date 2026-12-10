# Sistema de diseño (APP-05)

## Dirección visual

Se eligió una sola dirección con dos caras, en lugar de dos propuestas separadas:

- **Realidad**: sobria y centrada en datos. Neutros cálidos, acento cobre, tipografía del sistema y cifras con ancho fijo (`tabular-nums`). Sigue el tema claro u oscuro del sistema.
- **Ficción**: experimental. Siempre oscura, acento violeta y títulos con serifa. Marca que lo que se ve son simulaciones, no datos reales.

El apartado activo se guarda en `document.documentElement.dataset.mode` (`realidad` o `ficcion`) y cambia las variables CSS.

## Variables (`apps/web/src/styles.css`)

| Grupo      | Variables                                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Tipografía | `--font-body`, `--font-display` (serifa en Ficción), `--font-mono`                                                            |
| Espaciado  | `--space-1` (4 px) a `--space-7` (48 px)                                                                                      |
| Bordes     | `--radius` (8 px), `--radius-small` (6 px)                                                                                    |
| Color      | `--bg`, `--surface`, `--surface-2`, `--text`, `--muted`, `--border`, `--accent`, `--accent-text`, `--up`, `--down`, `--error` |

Todos los pares de texto y fondo cumplen contraste AA (4,5:1) en los tres temas: Realidad claro, Realidad oscuro y Ficción.

## Navegación

- `src/routes.ts` define los dos apartados y sus secciones (R1–R8, F1–F4, Buscar cartas y Datos). La ruta vive en el hash: `#/realidad/coleccion`.
- Cada sección tiene `ready`; las que aún no existen muestran el estado vacío «En construcción» y la marca «pronto» en el menú.
- Al cambiar de sección el foco pasa al título (útil con teclado y lector de pantalla). Hay un enlace «Saltar al contenido».
- En pantallas de menos de 760 px el menú lateral pasa a ser una fila con desplazamiento horizontal.

## Movimiento

GSAP anima la entrada del contenido: 0,45 s al cambiar de apartado y 0,2 s entre secciones. Con «reducir movimiento» activado en el sistema no hay animación.

## Componentes (`src/ui.tsx`)

| Componente   | Uso                                                                             |
| ------------ | ------------------------------------------------------------------------------- |
| `Panel`      | Contenedor con título y descripción                                             |
| `MetricCard` | Una cifra con etiqueta, variación opcional (verde si sube, rojo si baja) y nota |
| `EmptyState` | Qué falta y qué hacer; acepta un botón de acción                                |
| `Skeleton`   | Marcador de carga con líneas                                                    |

## Pendiente

- Tabla de cartas virtualizada (llega con la colección, R1).
- Gráfico de precio completo con ejes y tooltip (ahora hay una línea simple en la ficha de carta).
