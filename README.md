# MTG · Realidad y Ficción

App personal para gestionar mi colección de Magic: The Gathering y analizar su mercado. Se ejecuta en local, en mi ordenador.

La especificación completa está en [SPEC.md](SPEC.md) y el esquema de la base de datos en [docs/schema.sql](docs/schema.sql).

## Requisitos

- Node.js 20 o superior (`node -v` para comprobarlo).
- Para las funciones de IA: la app de escritorio de Claude (o Claude Code) con tu plan. No hace falta clave de API: ver «Usar la IA con tu plan de Claude».
- Opcional (modo avanzado): una clave de la API de Anthropic, de pago aparte.

## Usar la app en Windows (acceso directo y barra de tareas)

- **Primera vez**: descarga [`scripts/windows/Instalar MTG.bat`](scripts/windows/Instalar%20MTG.bat) y ábrelo. Instala la app en `%USERPROFILE%\mtg-app`, la compila, crea el acceso directo **MTG** en el escritorio y en el menú Inicio, y la abre.
- **Barra de tareas**: menú Inicio › busca «MTG» › clic derecho › «Anclar a la barra de tareas». Windows no deja que un programa se ancle solo.
- **Uso diario**: el acceso directo **MTG**. Arranca el servidor oculto (sin ventana negra) si no está en marcha y abre la app en una ventana propia de Edge o Chrome. Al cerrar la ventana, el servidor se apaga solo a los 15 minutos.
- **Actualizar**: `Actualizar MTG.bat`, en la carpeta de la app. Descarga la última versión, instala dependencias, compila y rehace los accesos directos.
- **Desarrollo**: `Probar MTG.bat` arranca el modo desarrollo (recarga en caliente y registro visible en la ventana). No hace falta para el uso diario.
- Si algo falla al abrir, el registro está en `data/servidor.log`.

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

## Actualizar la colección desde ManaBox con un clic

1. En el móvil, ManaBox: Colección › menú › Exportar › CSV, y guárdalo en una carpeta sincronizada con el ordenador (Google Drive, iCloud Drive u OneDrive).
2. En la app, **Datos y ajustes › Carpeta de ManaBox**: pon la ruta de esa carpeta en el ordenador (o `MANABOX_DIR` en `.env`).
3. En **Importar CSV** verás el CSV más reciente, su fecha y las altas, cambios y bajas. «Actualizar desde ManaBox» reemplaza lo importado de ManaBox; lo añadido a mano no cambia.

Avisa si el CSV más reciente es anterior a tu última importación (no se ha exportado o sincronizado de nuevo).

## Usar la IA con tu plan de Claude (conector MCP)

Por defecto la app no llama a ninguna API de pago. Las explicaciones de variaciones, los análisis de resúmenes, los escenarios y el chat los hace la app de Claude con tu plan, a través del conector local **mtg-app**: Claude lee tus datos con él y guarda el resultado en la app.

Instalación (una vez, en el ordenador donde está la app):

1. Ejecuta `npm run mcp:config`. Muestra la configuración exacta con las rutas de tu ordenador.
2. **App de escritorio de Claude**: menú de Claude (barra de menús en Mac, bandeja del sistema en Windows) › Ajustes › Desarrollador › Editar configuración. Se abre `claude_desktop_config.json` (en Mac: `~/Library/Application Support/Claude/`; en Windows: `%APPDATA%\Claude\`). Copia dentro el bloque `mcpServers` que mostró el comando. Si ya tenías otros servidores, añade solo la entrada `"mtg-app"` dentro de `mcpServers`.
3. Cierra la app de Claude del todo y ábrela otra vez. El conector aparece en la lista de conectores del chat.
4. **Claude Code** (opcional): ejecuta el comando `claude mcp add --scope user mtg-app -- …` que muestra el paso 1. Compruébalo con `claude mcp list` o `/mcp`.

**Mayores variaciones no necesita nada de lo anterior**: el botón «Explicar» ejecuta Claude Code en este ordenador, muestra el progreso y deja la explicación en la misma pantalla. Solo hace falta tener Claude Code instalado y con la sesión iniciada (`claude`). Usa tu plan, no la API de pago. Si no lo encuentra, indica su ruta en `CLAUDE_PATH` dentro de `.env`.

Uso del resto: en la app, los botones de IA dicen «… en Claude». Copian una instrucción; pégala en un chat de Claude, deja que trabaje y pulsa «Ya está: ver resultado».

Consejos:

- Crea un proyecto en Claude llamado «MTG» y usa sus chats para esto. En las instrucciones del proyecto puedes poner: «Usa siempre el conector mtg-app para datos de mi colección y precios. Etiqueta cada afirmación como confirmado, probable o posible. El objetivo es costear el hobby, no maximizar ingresos».
- El conector abre la misma base de datos que la app: no hace falta que la app esté arrancada para usarlo.
- Las herramientas que guardan (`save_*`, `create_simulation`) piden tu aprobación en Claude la primera vez.
- Si Claude no lo ve, revisa los registros: en Mac `~/Library/Logs/Claude/mcp-server-mtg-app.log`; en Windows `%APPDATA%\Claude\logs`.

Modo avanzado: en **Ajustes › Cómo se usa la IA** puedes volver a la API de pago (necesita `ANTHROPIC_API_KEY` en `.env`, con el límite mensual de 2 €). No pongas la clave como variable de entorno del sistema: Claude Code la usaría y te cobraría por API.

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
| `npm run mcp:config` | Muestra cómo conectar el conector de Claude   |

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
- La IA solo se ejecuta por orden directa. Por defecto la hace la app de Claude con tu plan (conector MCP); el modo API muestra el coste estimado antes y tiene un límite mensual (2 € por defecto).
- El conector MCP no escribe nada en la salida estándar salvo el protocolo (los avisos van a stderr).

## Avisos conocidos

- `npm audit` muestra un aviso moderado de esbuild dentro de `drizzle-kit`. Es una herramienta de desarrollo que solo se usa para regenerar tipos y no expone ningún servidor, así que no afecta a la app.
