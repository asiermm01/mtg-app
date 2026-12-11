# MTG · Realidad y Ficción

App personal para gestionar mi colección de Magic: The Gathering y analizar su mercado. Se ejecuta en local, en mi ordenador.

La especificación completa está en [SPEC.md](SPEC.md) y el esquema de la base de datos en [docs/schema.sql](docs/schema.sql).

## Requisitos

- Node.js 20 o superior (`node -v` para comprobarlo).
- Opcional: una clave de la API de Anthropic. Solo hace falta para las funciones de IA, que nunca se ejecutan solas.

## Arrancar

```bash
npm install
cp .env.example .env      # en Windows: copy .env.example .env
npm run dev
```

- Web: <http://127.0.0.1:5173>
- Servidor: <http://127.0.0.1:3001/api/health>

Al arrancar, el servidor crea la base de datos en `data/mtg.db` y aplica las migraciones pendientes.

`npm run dev` abre la app en el navegador. En el apartado **Datos**:

1. Pulsa **Actualizar catálogo** la primera vez (descarga unos 500 MB y tarda unos minutos).
2. Pulsa **Actualizar precios**. La primera vez, marca «Cargar también los últimos 90 días».

Copias de seguridad: el servidor hace una al día en `data/backups` (7 diarias y 4 semanales). Para restaurar, para el servidor y ejecuta `npm run db:restore -- mtg-AAAA-MM-DD.db` (sin nombre, lista las copias).

Nada se descarga solo: los datos se actualizan cuando pulsas los botones (decisión D9). Solo se guardan precios de cartas de 1 € o más, salvo las de tu colección, favoritos y proxies (D8). También puedes actualizar desde la terminal con `npm run catalog:sync` y `npm run prices:sync -- --backfill`.

## Comandos

| Comando              | Qué hace                                      |
| -------------------- | --------------------------------------------- |
| `npm run dev`        | Arranca servidor y web con recarga automática |
| `npm test`           | Ejecuta todos los tests                       |
| `npm run typecheck`  | Comprueba los tipos de TypeScript             |
| `npm run lint`       | Revisa formato y errores con Biome            |
| `npm run format`     | Corrige el formato automáticamente            |
| `npm run build`      | Compila todo para producción                  |
| `npm run db:migrate` | Aplica las migraciones pendientes             |

## Estructura

```
apps/web         Interfaz (React + Vite + TypeScript)
apps/server      API, base de datos, ingesta e IA (Node + Fastify + SQLite)
packages/shared  Tipos, contratos de la API (Zod) y utilidades de dinero
docs/            Esquema y documentación
data/            Base de datos y descargas (no se sube a git)
```

## Cambiar la base de datos

1. Añade una migración nueva en `apps/server/migrations/` con el siguiente número (`0002_descripcion.sql`). Nunca edites una migración ya aplicada.
2. `npm run db:migrate`
3. `npm run db:types -w @mtg/server` para regenerar los tipos de Drizzle (`src/db/schema.ts` y `relations.ts`).

## Reglas del proyecto

- Dinero siempre en céntimos enteros (`packages/shared/src/money.ts`).
- La clave de la API solo vive en el servidor; la web nunca la recibe.
- La IA solo se ejecuta por orden directa, con coste estimado antes y un límite mensual (2 € por defecto).

## Avisos conocidos

- `npm audit` muestra un aviso moderado de esbuild dentro de `drizzle-kit`. Es una herramienta de desarrollo que solo se usa para regenerar tipos y no expone ningún servidor, así que no afecta a la app.
