# App MTG: Realidad y Ficción — Especificación

Versión 0.2 · APP-01 · 10 de diciembre de 2026 · Estado: aprobada

Aplicación web personal, de uso local y un solo usuario, para gestionar una colección de Magic: The Gathering y analizar su mercado. Tiene dos grandes apartados:

- **Realidad**: datos reales de mi colección y del mercado.
- **Ficción**: simulación, predicción y análisis.

Fiabilidad de las afirmaciones: [CONFIRMADO], [PROBABLE], [POSIBLE].

---

## 1. Usuario y restricciones

- Un solo usuario, en España. Mercado principal: Cardmarket. Moneda base: EUR.
- Colección catalogada en **ManaBox** (formato de importación prioritario).
- Se ejecuta en local (`localhost`). Sin cuentas, sin despliegue en la fase 1.
- Domina JavaScript, GSAP, Three.js, p5.js y ml5.js.
- La app informa; no da asesoramiento financiero.

## 2. Arquitectura

```mermaid
flowchart LR
  subgraph Fuentes
    SF[Scryfall bulk data]
    MJ[MTGJSON precios]
    CM[Guía de precios Cardmarket]
    US[Uso de cartas y arquetipos<br/>APP-12, por decidir]
    MB[CSV de ManaBox]
  end
  subgraph Servidor["Servidor local (Node + Fastify)"]
    JOBS[Trabajos programados<br/>APP-18]
    ING[Ingesta y normalización<br/>APP-03, APP-04, APP-12]
    DB[(SQLite)]
    API[API REST]
    AI[Módulo IA<br/>API de Claude + herramientas]
    MODEL[Modelo de especulación<br/>APP-15]
  end
  subgraph Web["Web (React + Vite)"]
    R[Realidad]
    F[Ficción]
  end
  SF & MJ & CM & US --> ING
  MB --> API
  JOBS --> ING
  ING --> DB
  DB <--> API
  DB --> MODEL --> DB
  AI <--> DB
  API <--> AI
  API <--> R & F
```

| Capa               | Tecnología                           | Motivo                                   |
| ------------------ | ------------------------------------ | ---------------------------------------- |
| Web                | React + Vite + TypeScript, GSAP      | Stack del usuario; animación controlada  |
| Servidor           | Node.js 20+ + TypeScript + Fastify   | Mismo lenguaje en todo el proyecto       |
| Base de datos      | SQLite + Drizzle ORM                 | Sin servidor, un archivo, copias fáciles |
| Validación y tipos | Zod en `packages/shared`             | Un único contrato entre web y servidor   |
| IA                 | API de Claude solo desde el servidor | La clave nunca llega al navegador        |
| Tests              | Vitest                               | Rápido y compatible con Vite             |

Estructura del repositorio (APP-02):

```
apps/web        interfaz
apps/server     API, ingesta, trabajos, IA
packages/shared tipos, esquemas Zod, utilidades de dinero
docs/           schema.sql, decisiones, informes
data/           descargas y base de datos (fuera de git)
```

## 3. Reglas transversales

1. **Dinero en céntimos enteros** (`*_cents INTEGER`). Porcentajes de comisión en puntos básicos (`*_bp`, 100 bp = 1 %). Redondeo solo al mostrar.
2. **Todo precio guarda fuente, moneda y fecha.** USD → EUR con el tipo de cambio diario del BCE del mismo día.
3. **Registros inmutables**: revisiones de precio, operaciones simuladas y predicciones no se editan; solo se anotan.
4. **La IA propone, no decide.** Cada explicación, recomendación o predicción muestra datos, fuentes y fiabilidad. Ninguna cifra de un texto generado puede faltar en los datos que se le pasaron.
5. **Todo lo predictivo se mide.** Recomendaciones, escenarios y especulaciones se guardan en `predictions` y se evalúan al vencer.
6. **Tarifas de plataformas en datos, nunca en código**, con fuente y fecha de verificación.
7. **Sin scraping** de Cardmarket ni TCGplayer. Cada fuente documenta sus condiciones de uso en la sección 6.
8. **IA solo por orden directa (D3)**: ninguna llamada a la API de Claude se hace de forma automática, programada ni en segundo plano. Solo se ejecuta cuando pulso un botón o envío un mensaje, y antes muestra el coste estimado. Cada llamada se registra en `ai_usage`; límite mensual configurable (2 € por defecto) y la app bloquea las llamadas al alcanzarlo.

## 4. Funciones

### 4.1 Realidad

| ID  | Función             | Qué hace                                                                                                                                                                                        | Tablas                                                | Endpoints                                                                                    | Tarea  |
| --- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------ |
| R1  | Colección           | Ver, añadir, editar y filtrar cartas; valor total y plusvalía                                                                                                                                   | `collection_items`, `cards`, `price_latest`           | `GET/POST/PATCH/DELETE /api/collection`                                                      | APP-06 |
| R2  | Importación CSV     | ManaBox primero; también Delver Lens, Moxfield, Deckbox y genérico; vista previa y resolución de dudas                                                                                          | `import_batches`, `import_rows`, `collection_items`   | `POST /api/imports`, `GET /api/imports/:id`, `POST /api/imports/:id/commit`                  | APP-07 |
| R3  | Revisión de precios | Bajo demanda; crea un registro inmutable con el precio de colección, favoritos y proxies; compara con revisiones anteriores                                                                     | `price_checks`, `price_check_items`                   | `POST /api/price-checks`, `GET /api/price-checks`, `GET /api/price-checks/:id/diff?vs=`      | APP-08 |
| R4  | Mayores variaciones | Subidas y bajadas en 7, 30 y 180 días; filtro colección o mercado; se resaltan las cartas cuyo cambio absoluto supera 1 € (D7); explicación con IA solo al pulsar el botón                      | `price_history`, `explanations`                       | `GET /api/movers`, `POST /api/movers/:cardId/explain`                                        | APP-09 |
| R5  | Favoritos           | Cartas marcadas, estén o no en la colección; alertas por % o precio objetivo                                                                                                                    | `favorites`, `alerts`                                 | `GET/POST/DELETE /api/favorites`                                                             | APP-10 |
| R6  | Proxies a comprar   | Cartas que juego con proxy; precio objetivo; importar lista de mazo; pasar a colección al comprar                                                                                               | `proxy_wishlist`, `alerts`                            | `GET/POST/PATCH /api/proxies`, `POST /api/proxies/import`, `POST /api/proxies/:id/purchased` | APP-11 |
| R7  | Tendencias de uso   | Uso de cartas y arquetipos en el tiempo                                                                                                                                                         | `usage_series`, `archetype_series`                    | `GET /api/trends`                                                                            | APP-12 |
| R8  | Resúmenes           | Semana, mes y medio año: variaciones, tendencias y recomendaciones a largo plazo. Las cifras se calculan solas y sin coste; el análisis redactado con IA solo se genera cuando lo pido (D3)     | `summaries`, `predictions`                            | `GET /api/summaries`, `POST /api/summaries`                                                  | APP-13 |
| R9  | Cartas vendibles    | Repetidas (más de una unidad por oracle_id): elijo qué copias conservar; ventas fuertes (≥ 3 €) con precio sugerido, neto y aviso de tendencia; lotes de bulk; publicadas y historial de ventas | `keep_choices`, `sale_listings`, `sale_listing_items` | `GET /api/sellable`, `PUT /api/sellable/choices/:oracleId`, `GET/POST /api/sales`            | APP-24 |

### 4.2 Ficción

| ID  | Función                   | Qué hace                                                                                                                                             | Tablas                                                                                                              | Endpoints                                                                                | Tarea  |
| --- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------ |
| F1  | Simulaciones              | Operaciones imaginarias; evaluación a 2, 6 y 12 semanas con comisiones; carta de control al azar                                                     | `simulated_trades`, `trade_notes`, `trade_evaluations`                                                              | `GET/POST /api/sim/trades`, `POST /api/sim/trades/:id/notes`, `GET /api/sim/performance` | APP-14 |
| F2  | Especulación              | Probabilidad de subida o bajada por encima de un umbral, con acierto histórico y línea base                                                          | `predictions`, `model_runs`                                                                                         | `GET /api/spec/predictions`, `POST /api/spec/run`, `GET /api/spec/backtest`              | APP-15 |
| F3  | Comparador de plataformas | Ingreso neto por plataforma para mis listas                                                                                                          | `platforms`, `trade_lists`, `trade_list_items`                                                                      | `GET/POST /api/lists`, `GET /api/lists/:id/compare`, `GET/PATCH /api/platforms`          | APP-16 |
| F4  | Chat y escenarios         | Chat con herramientas sobre nichos; escenarios (spoiler, prohibición, reimpresión) que devuelven cartas afectadas con evidencia                      | `chat_threads`, `chat_messages`, `scenarios`, `predictions`                                                         | `POST /api/chat/:threadId` (streaming), `POST /api/scenarios`                            | APP-17 |
| F5  | Cajas de sobres           | Valor esperado neto de abrir una caja, simulación de 10.000 cajas, probabilidad de beneficio y ranking; estimaciones guardadas para medir su acierto | `booster_configs`, `booster_sheets`, `booster_sheet_cards`, `sealed_boxes`, `sealed_box_prices`, `sealed_estimates` | `GET /api/sealed`, `GET /api/sealed/ranking`                                             | APP-22 |

### 4.3 Transversal

| Función                       | Tablas                                                                      | Endpoints                                        | Tarea          |
| ----------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------ | -------------- |
| Catálogo de cartas y búsqueda | `cards`                                                                     | `GET /api/cards/search?q=`, `GET /api/cards/:id` | APP-03         |
| Precios y tipo de cambio      | `price_sources`, `price_latest`, `price_history`, `fx_rates`, `mtgjson_map` | `GET /api/cards/:id/prices`                      | APP-04         |
| Trabajos y copias             | `job_runs`                                                                  | `GET /api/jobs`, `POST /api/jobs/:name/run`      | APP-18         |
| Ajustes y gasto de IA         | `settings`, `ai_usage`                                                      | `GET/PATCH /api/settings`, `GET /api/ai-usage`   | APP-02, APP-09 |

## 5. Modelo de datos

El esquema inicial de APP-01 está en [`docs/schema.sql`](docs/schema.sql); el esquema vigente es la suma de las migraciones de `apps/server/migrations/`. Resumen:

```mermaid
erDiagram
  cards ||--o{ collection_items : "en colección"
  cards ||--o{ price_latest : "último precio por fuente"
  cards ||--|| card_keys : "clave entera"
  card_keys ||--o{ price_history : "historial D1"
  cards ||--o{ favorites : ""
  cards ||--o{ proxy_wishlist : "edición preferida"
  price_checks ||--o{ price_check_items : "contiene"
  cards ||--o{ price_check_items : ""
  cards ||--o{ simulated_trades : ""
  simulated_trades ||--o{ trade_evaluations : "a 2, 6, 12 semanas"
  simulated_trades ||--o{ trade_notes : "anotaciones"
  platforms ||--o{ simulated_trades : ""
  cards ||--o{ predictions : ""
  scenarios ||--o{ predictions : "origen"
  summaries ||--o{ predictions : "origen"
  trade_lists ||--o{ trade_list_items : ""
  chat_threads ||--o{ chat_messages : ""
  import_batches ||--o{ import_rows : ""
```

Claves de diseño:

- **Identidad de carta**: `cards.id` es el id de Scryfall (una impresión concreta). `oracle_id` agrupa todas las impresiones de una misma carta. Se guardan también `mtgjson_uuid`, `cardmarket_id` y `tcgplayer_id` para cruzar fuentes.
- **Acabado**: `finish` ∈ {`nonfoil`, `foil`, `etched`} en colección, precios y operaciones; el precio de una foil no es el de la normal.
- **Estado**: escala de Cardmarket {`MT`, `NM`, `EX`, `GD`, `LP`, `PL`, `PO`}; APP-07 mapea las escalas de otras apps.
- **Dos precios por carta (D1)**: tendencia de Cardmarket y media de plataformas en EUR, calculados a partir de `price_latest`.
- **Precios de mercado** en `price_latest` (último día, por fuente y tipo) y `price_history` (historial diario de D1); ver D8. Las revisiones del usuario (`price_checks`) copian el precio usado en ese momento para ser inmutables aunque cambien los datos de mercado.
- **Proxies** guardan `oracle_id` (la carta que necesito) y, opcionalmente, la edición preferida.

## 6. Fuentes de datos

| Fuente                             | Qué aporta                                                         | Frecuencia   | Uso previsto                   | Fiabilidad                                  | Verificar en                             |
| ---------------------------------- | ------------------------------------------------------------------ | ------------ | ------------------------------ | ------------------------------------------- | ---------------------------------------- |
| Scryfall bulk data (Default Cards) | Catálogo, ids, imágenes, legalidades, Reserved List                | Cada 12 h    | Catálogo y búsqueda            | [CONFIRMADO]                                | APP-03: límites y cabeceras obligatorias |
| MTGJSON AllPricesToday             | Cardmarket, TCGplayer, Card Kingdom (venta y recompra), Cardsphere | Diaria       | Precios diarios                | [CONFIRMADO]                                | APP-04: licencia y atribución            |
| MTGJSON AllPrices                  | Historial reciente de precios                                      | Diaria       | Arranque del historial         | [PROBABLE] solo unos 90 días                | APP-04                                   |
| Guía de precios de Cardmarket      | Tendencia y medias de 1, 7 y 30 días en EUR                        | Diaria       | Precio de referencia en España | [CONFIRMADO] descarga pública para usuarios | APP-04: condiciones y formato            |
| Tipo de cambio del BCE             | USD → EUR                                                          | Diaria       | Conversión                     | [CONFIRMADO]                                | APP-04                                   |
| EDHREC y webs de metajuego         | Uso de cartas y arquetipos                                         | —            | Tendencias                     | [POSIBLE] sin API oficial                   | APP-12: investigación y aprobación       |
| CSV de ManaBox                     | Mi colección                                                       | Bajo demanda | Importación                    | [CONFIRMADO]                                | APP-07: columnas actuales del export     |

### 6.1 Condiciones de Scryfall (verificadas en APP-03)

- Entre 50 y 100 ms entre peticiones a `api.scryfall.com`; los archivos de `*.scryfall.io` no tienen ese límite. La app solo hace 1 petición al índice y 1 descarga por sincronización.
- Guardar en caché al menos 24 horas: la app no sincroniza dos veces en menos de 24 horas salvo con `--force`.
- Los datos se pueden usar gratis para software de Magic siempre que aporte valor; no se pueden poner tras un pago, ni republicar tal cual, ni usar el logo o el nombre de Scryfall insinuando respaldo.
- Imágenes: no recortar el copyright ni el nombre del artista, no deformarlas ni ponerles marcas de agua.
- Se envían `User-Agent` y `Accept` identificando la app. [PROBABLE] Scryfall los exige; la copia de su documentación consultada no lo menciona, pero no cuesta nada enviarlos.

### 6.2 Catálogo y búsqueda (APP-03)

- Se usa **Default Cards** (cada carta en inglés, o en su idioma si solo existe en uno). El idioma real de cada copia de la colección se guarda en `collection_items.language`; el precio no distingue idiomas (sección 9).
- `card_names` guarda un nombre por `oracle_id`, normalizado (sin tildes, ligaduras expandidas, sin signos). La búsqueda usa un índice FTS5 de trigramas y puntúa por similitud, por lo que tolera erratas, nombres parciales y cartas de dos caras.
- Las fichas de serie de arte y las fichas de token se penalizan para que no salgan antes que la carta real.
- Rendimiento medido con 100.000 cartas (archivo de 408 MB): importación en 8 s con un pico de 259 MB de memoria; búsqueda media de 12 ms.

### 6.3 Precios (APP-04)

- **MTGJSON** publica sus datos con licencia MIT, que permite usarlos sin restricciones manteniendo el aviso de copyright. No menciona condiciones aparte para los precios.
- **Guía de Cardmarket**: archivo JSON público (`downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_1.json`) que Cardmarket ofrece a sus usuarios. Se descarga una vez al día, se usa solo en local y no se redistribuye. Sus productos se cruzan con el catálogo mediante `cards.cardmarket_id` (de Scryfall).
- **Sin conexión**: cada fuente se guarda en `data/prices/`. Si una descarga falla, se usa la última copia y se avisa; si falla la guía de Cardmarket, su precio de referencia se toma de MTGJSON.
- **Orden de cálculo de D1**: referencia = tendencia de la guía de Cardmarket (o Cardmarket vía MTGJSON); media = media ponderada en EUR de Cardmarket, TCGplayer, Card Kingdom, Cardsphere y Mana Pool (pesos en `price_sources.weight`). Los precios de recompra y de MTGO no entran.
- **Rendimiento medido** con 100.000 cartas: sincronización en 18 s con un pico de 580 MB de memoria; consulta de precios de una carta en 0,1 ms.

No disponibles: API de Cardmarket (no acepta solicitudes nuevas), API de TCGplayer (cerrada a desarrolladores nuevos) y scraping de ambas.

### 6.4 Datos de uso de cartas y arquetipos (APP-12)

Investigación del 11/12/2026. Regla: nada se extrae de una fuente sin permiso documentado.

| Fuente                                  | Qué ofrece                                              | Condiciones encontradas                                                                                                                         | Decisión                                                                                                                               |
| --------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Scryfall (datos masivos ya descargados) | Campo `edhrec_rank` por carta: popularidad en Commander | Las condiciones de la API de Scryfall ya aceptadas en 6.1 cubren el uso de sus datos                                                            | **Implementado.** Una foto por cada actualización del catálogo en `usage_series` (fuente `scryfall`, métrica `edhrec_rank`)            |
| EDHREC                                  | Uso de cartas por comandante y por tema                 | No se ha encontrado una API pública documentada ni permiso para acceso automático (existen raspadores de terceros, que no cuentan como permiso) | No se implementa. Alternativa: el rango de Scryfall y la importación manual                                                            |
| MTGGoldfish                             | Cuotas de metajuego y listas                            | Sin API pública. En 2015 dejó de publicar datos de metajuego de MTGO a petición de Wizards                                                      | No se implementa. Alternativa: importación manual                                                                                      |
| MTGTop8 y otros sitios de torneos       | Resultados y listas                                     | Sin condiciones de uso automatizado verificadas                                                                                                 | No se implementa. Alternativa: importación manual                                                                                      |
| Importación manual                      | Lo que yo copie de cualquier web                        | Uso personal de datos que consulto a mano                                                                                                       | **Implementado.** «arquetipo, cuota» → `archetype_series`; «carta, nº de mazos» → `usage_series` (métrica `decks`), con fecha y fuente |

Frecuencia: el rango de Scryfall se guarda cada vez que pulso «Actualizar catálogo» (como mucho una vez al día por la norma de 24 horas). Los datos manuales, cuando los pego. Si alguna fuente publica una API con permiso, se añadiría como nueva fila de esta tabla.

### 6.5 Especulación: método y backtesting (APP-15)

- **Modelo** (`logit-v1`): dos regresiones logísticas (sube o baja más del umbral, 10 % por defecto) por horizonte (2, 6 y 12 semanas), con descenso de gradiente y regularización L2 sobre variables estandarizadas. Variables en el día t, calculadas solo con datos hasta t: momento a 7 y 30 días (log del cambio), volatilidad de 30 días, log del precio, popularidad en Commander (rango EDHREC de APP-12), si tiene rango, lista reservada y años desde la última impresión. Los spoilers y el calendario de lanzamientos no entran en el modelo: no sabemos en qué fecha se conocieron, y usarlos filtraría datos del futuro en el backtesting.
- **Backtesting**: una muestra por carta y semana (acabado normal, cartas de 2 € o más, hasta 3.000 cartas). Partición cronológica: el 70 % más antiguo entrena y el resto evalúa; se descartan del entrenamiento las muestras cuya etiqueta cae en el periodo de prueba. Mínimo: 200 muestras de entrenamiento y 50 de prueba.
- **Línea base ingenua**: la frecuencia histórica de subidas (o bajadas) en el entrenamiento. Métricas: Brier del modelo y de la base, AUC y frecuencia real. Si el modelo no mejora el Brier de la base, la app lo dice en rojo.
- **Informe**: los resultados dependen de tu historial local, así que se calculan en la app («Recalcular backtesting») y se guardan en `model_runs` con fecha. Con el historial inicial de 90 días solo hay datos para 2 semanas (58 días) y 6 semanas (86 días); 12 semanas necesita 128 días. En los datos de prueba de este entorno no hay historial suficiente, así que aún no hay cifras reales que anotar aquí.
- **Predicciones**: no se muestra ninguna probabilidad sin un backtesting válido. Cada predicción guardada va a `predictions` (origen `model`) y se resuelve al vencer con el precio guardado de esa fecha, igual que las de los resúmenes (APP-13).

### 6.6 Cajas de sobres (APP-22)

Investigado el 13/12/2026:

- **Configuración de sobres**: MTGJSON (licencia MIT) publica en el archivo de cada edición (`https://mtgjson.com/api/v5/{SET}.json.gz`) la clave `booster`, con una configuración por tipo de sobre (`play`, `draft`, `set`, `collector`…). Cada `BoosterConfig` tiene `boosters` (configuraciones de sobre con `contents` {hoja: cartas} y `weight`), `boostersTotalWeight` y `sheets` (cada hoja con `cards` {uuid: peso}, `totalWeight`, `foil` y, opcionales, `allowDuplicates`, `balanceColors` y `fixed`). Se descarga solo al pulsar el botón (D9) y se guarda en `booster_configs`, `booster_sheets` y `booster_sheet_cards`. Los uuid se traducen a cartas del catálogo con el `scryfallId` del propio archivo y, si no, con `cards.mtgjson_uuid`.
- **Precio del producto sellado**: MTGJSON describe el producto sellado (`sealedProduct`) pero su archivo de precios cubre cartas sueltas (petición abierta en su repositorio para añadir sellado). No se ha encontrado una fuente abierta y fiable de precios de cajas, así que el precio se introduce a mano **con su fuente obligatoria**, y cada cambio queda en `sealed_box_prices` (evolución del precio de la caja cerrada).
- **Sobres por caja**: valores habituales editables (play y draft 36, set 30, collector 12, jumpstart 24).

Método:

1. **Valor de cada carta**: precio de referencia de esa edición y acabado (hoja foil → foil, o etched si la carta solo existe así), con el mismo descuento de publicación que en Cartas vendibles (3 %), menos las tarifas de Cardmarket del comparador (APP-16). Si la referencia no llega al precio mínimo de venta (1 € por defecto) o no hay precio guardado (D8 solo guarda cartas de 1 € o más), cuenta como bulk a un valor editable (0 € por defecto). Cartas recién abiertas: estado NM e idioma de la caja.
2. **Valor esperado** analítico: Σ configuraciones (peso) × Σ hojas (cartas × valor medio ponderado de la hoja); una hoja `fixed` aporta todas sus cartas.
3. **Monte Carlo** con semilla fija (mulberry32): 10.000 cajas por defecto. Dentro de un sobre, una hoja sin `allowDuplicates` no repite carta. Por eso la media simulada puede diferir algo del valor esperado analítico, que no aplica esa regla. Resultado: media, mediana, P10, P90 y probabilidad de que el valor neto supere el precio de la caja. Rendimiento medido: ~0,3 s por caja de 36 sobres (test: menos de 5 s).
4. **Avisos**: caída de precios tras el lanzamiento, liquidez de las cartas caras, reimpresiones y prohibiciones, porcentaje de cartas sin precio y cartas fuera del catálogo.
5. **Estimaciones** (`sealed_estimates`, inmutables): se guardan con horizonte de 2, 6, 12 o 26 semanas. Al vencer se recalcula el valor esperado con los precios de ese día y el último precio de la caja. Es un acierto si la predicción «beneficio probable» (p ≥ 0,5) coincide con que el valor supere al precio. No usa la tabla `predictions` porque esta es por carta.

## 7. IA

- **Modo por defecto: «claude» (APP-19).** La IA la ejecuta la app de Claude del usuario con su plan, sin coste extra, a través del conector MCP local `mtg-app` (stdio, `apps/server/src/mcp`). Los botones de IA copian una instrucción lista para pegar; Claude lee los datos y guarda el resultado con herramientas validadas. El conector abre la misma base de datos (WAL, `busy_timeout` 5 s) y no registra nada en `ai_usage`.
  - Lectura: `search_cards`, `get_card`, `get_collection`, `get_movers`, `get_trends`, `get_simulations`, `get_platform_fees`, `net_for_sale`, `get_summaries`, `search_scryfall` (marcadas como solo lectura).
  - Escritura: `save_explanation` (sin evidencia la hipótesis baja a «posible»), `save_scenario` (descarta cartas sin evidencia o fuera del catálogo), `create_simulation` (inmutable), `save_prediction` (origen `chat`, precio de partida guardado; sin precio se rechaza), `save_summary_analysis` (recomendaciones → predicciones; cifras no verificadas marcadas).
  - Las instrucciones del servidor repiten las reglas: datos frente a opinión con fiabilidad, enfoque en costear el hobby, cartas de 1 € o más, sin asesoramiento financiero, guardar solo si el usuario lo pide.
  - Instalación: `npm run mcp:config` (README).
- **Modo avanzado: «api»** (Ajustes › Cómo se usa la IA). Llamadas solo desde el servidor, con la clave en `.env`. Sin clave, la app funciona entera salvo estas funciones.
- **Solo por orden directa (D3)**: explicaciones (APP-09), análisis de resúmenes (APP-13), escenarios y chat (APP-17). Ningún trabajo programado llama a la IA.
- Antes de cada llamada se muestra el coste estimado; al superar el límite mensual (2 € por defecto) las llamadas se bloquean hasta que lo suba.
- Modelo por defecto: el más ligero (Haiku) en todas las funciones. Se puede elegir uno superior en cada petición concreta.
- Herramientas disponibles para el modelo (APP-09, APP-17): consultar colección, historial de precios, predicciones y su acierto, uso de cartas (si APP-12 existe) y búsqueda en Scryfall.
- Toda respuesta guarda: modelo, herramientas usadas, coste y fecha.
- Formato de hipótesis: `{ afirmación, evidencia[], fiabilidad: confirmado|probable|posible }`.

## 8. Trabajos programados (APP-18)

Planificador propio en el servidor (`apps/server/src/jobs/scheduler.ts`): al arrancar (a los 5 segundos) y después cada hora ejecuta los trabajos cuya última ejecución tenga más antigüedad que su frecuencia. Si el ordenador estuvo apagado, cada trabajo pendiente se ejecuta una sola vez al volver. Un trabajo no se ejecuta dos veces en paralelo; las ejecuciones que quedaron a medias por un cierre se marcan como error al arrancar. Cada ejecución queda en `job_runs` con inicio, fin, duración y resultado, y se ven en Realidad › Datos. Ningún trabajo descarga datos (D9) ni llama a la IA (D3).

| Trabajo                       | Frecuencia             | Hace                                                                                                                                                 |
| ----------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Actualizar catálogo y precios | Solo bajo demanda (D9) | Botones de Realidad › Datos                                                                                                                          |
| `backup`                      | Cada 24 h              | Copia en caliente de SQLite en `data/backups/mtg-AAAA-MM-DD.db`; rotación: 7 más recientes y la más reciente de cada una de las 4 semanas anteriores |
| `evaluate`                    | Cada 24 h              | Evalúa operaciones simuladas (APP-14) y resuelve predicciones vencidas (APP-13 y APP-15)                                                             |
| `summaries`                   | Cada 24 h              | Crea las cifras semanal y mensual que falten (APP-13), sin IA                                                                                        |
| `alerts`                      | Cada 6 h               | Comprueba las alertas de favoritos y proxies                                                                                                         |

**Restauración**: con el servidor parado, `npm run db:restore` lista las copias y `npm run db:restore -- mtg-AAAA-MM-DD.db` la restaura. Antes verifica la copia (`PRAGMA integrity_check`) y guarda la base actual como `mtg.db.antes-de-restaurar`.

**Prueba de restauración (11/12/2026)**: sobre una copia de la base de pruebas, se hizo una copia de seguridad (la colección sumaba 805 cartas), se alteró la base (803.196 cartas) y se restauró con `npm run db:restore`. Resultado: 805 cartas e `integrity_check = ok`. Los tests automáticos repiten la prueba en cada ejecución.

## 9. Fuera de alcance en la fase 1

- Acceso desde el móvil o despliegue en internet.
- Compra o venta real automatizada en cualquier plataforma.
- Varios usuarios o cuentas.
- Precios por idioma (las fuentes disponibles no los distinguen de forma fiable).

## 10. Decisiones tomadas (10/12/2026)

| #   | Decisión                 | Resultado                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | Precio de una carta      | **Dos precios, siempre visibles**: (1) _Cardmarket_, la tendencia de la guía de Cardmarket, referencia para España; (2) _Media de plataformas_, media en EUR de las fuentes de venta disponibles. Valor de colección, revisiones y variaciones se calculan con los dos. Los cálculos de rentabilidad (simulador, comparador) usan el precio de cada plataforma concreta. La media se etiqueta como orientativa porque incluye precios de EE. UU. |
| D2  | Historial                | Acumular desde el primer día. El informe semestral y el backtesting estarán incompletos durante los primeros meses y la app lo indicará. El historial crece con cada actualización que pido (ver D9).                                                                                                                                                                                                                                            |
| D3  | Gasto en IA              | **Mínimo**: ninguna llamada automática, programada ni en segundo plano; todas por orden directa, con coste estimado antes y modelo ligero por defecto. Límite mensual de 2 € (ajustable) que bloquea las llamadas al alcanzarse.                                                                                                                                                                                                                 |
| D4  | Gestor de paquetes       | npm workspaces.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D5  | Cartas sin precio        | Se excluyen del valor y se listan aparte.                                                                                                                                                                                                                                                                                                                                                                                                        |
| D6  | Proxies                  | Por carta (`oracle_id`), con edición preferida opcional.                                                                                                                                                                                                                                                                                                                                                                                         |
| D7  | Resaltado de variaciones | Se resalta una carta cuando su cambio absoluto de precio por unidad supera 1 € (en cualquiera de los dos precios de D1), sea cual sea su porcentaje. Umbral ajustable en ajustes.                                                                                                                                                                                                                                                                |
| D8  | Precios guardados        | Solo se guardan precios de cartas (por edición y acabado) cuyo precio de Cardmarket sea de 1 € o más; si no hay precio de Cardmarket, se usa la media de plataformas. Las cartas de mi colección, favoritos y proxies se guardan siempre. `price_latest` guarda el detalle del último día por fuente; `price_history`, los dos precios de D1 por día. Umbral ajustable (`priceMinCents`).                                                        |
| D9  | Descargas                | **Ninguna descarga automática.** Catálogo y precios se actualizan solo cuando pulso «Actualizar» en la app o ejecuto el comando. El catálogo mantiene la norma de Scryfall de no descargarse más de una vez cada 24 horas. Los cálculos locales sin descargas ni IA sí pueden ser automáticos.                                                                                                                                                   |

## 11. Registro de cambios

- 0.1 (10/12/2026): primera versión (APP-01).
- 0.2 (10/12/2026): decisiones D1–D7 aprobadas; IA solo por orden directa.
- 2.7 (26/12/2026): APP-25. Botón «Explicar» en Mayores variaciones: el servidor ejecuta Claude Code (`claude --print`, modelo `sonnet`) con el plan del usuario y su propio conector `mtg-app`, solo por orden directa (D3), de una en una y con 6 minutos como máximo. Aislado con `--restricted`, `--strict-mcp-config` y `dontAsk`: solo búsqueda web, `get_card`, `get_trends` y `save_explanation`; se quitan las claves de API del entorno. Se da por terminado solo si la explicación quedó guardada. Endpoints: `POST /api/explain-runs`, `GET` y `DELETE /api/explain-runs/current`. Aviso «Posible precio anómalo» en subidas, calculado sin IA (`movers/anomaly.ts`): tendencia de al menos 2 veces el mínimo, sin respaldo de EE. UU. (1,5 veces) y con media de 1 día de al menos 2 veces la tendencia o 3 veces el precio de EE. UU. Con aviso o con explicaciones guardadas no arranca solo. Resúmenes, Chat y Escenarios siguen copiando la instrucción.
- 2.6 (13/12/2026): modo app para Windows. El servidor sirve la web compilada (`apps/web/dist`, @fastify/static) en el puerto 3001, así que basta un proceso. Lanzador `scripts/windows/MTG.vbs` (servidor oculto, ventana `--app` de Edge o Chrome), acceso directo con icono propio en escritorio y menú Inicio (`crear-accesos.ps1`), `Actualizar MTG.bat` (código, dependencias, compilación y accesos). Con `MTG_IDLE_EXIT_MINUTES` el servidor se apaga tras ese tiempo sin peticiones; la web envía un latido cada minuto. Manifiesto web e icono. Comprobación de conexión con las fuentes y aviso de bloqueos de LaLiga (`GET /api/sources/check`).
- 2.5 (13/12/2026): APP-22. Ficción › F5 Cajas de sobres (sección 6.6), migración 0009, ajustes `sealedMinSaleCents` y `sealedBulkCardCents`. Endpoints: `GET /api/sealed` (también resuelve estimaciones vencidas), `POST /api/sealed/boosters` (descarga bajo demanda), `POST /api/sealed/boxes`, `GET /api/sealed/boxes/:id`, `GET /api/sealed/ranking?boosterName=&year=` (ordenado por probabilidad de beneficio y valor/precio), `POST /api/sealed/boxes/:id/estimates`.
- 2.4 (13/12/2026): APP-20. ManaBox con un clic: ajuste `manaboxFolder` (o `MANABOX_DIR` en `.env`), validado como carpeta existente. `GET /api/import/manabox/folder` busca el CSV más reciente de la carpeta (por fecha de modificación) y calcula, sin importar, altas, cambios de cantidad y bajas frente a lo importado de ManaBox (lo manual no cuenta), las filas que no se pueden importar y si el CSV es el ya importado o anterior a la última importación. `POST /api/import/manabox/folder/import` con `confirm=true` y el nombre del archivo revisado importa en modo reemplazo (si el archivo más reciente cambió entre medias, se rechaza). Sin APIs privadas de ManaBox.
- 2.3 (13/12/2026): APP-24. Realidad › Cartas vendibles (R9), calculado sin descargas ni IA. Una carta (oracle_id: todas sus ediciones, acabados e idiomas) es vendible con más de una unidad. Las copias se identifican por la firma `card_id|acabado|idioma|estado`, que sobrevive a la importación de ManaBox en modo reemplazo. **Ventas fuertes** (copias de `sellStrongMinCents`, 3 € por defecto): aviso «Elige con qué copia quedarte», visible solo si hay cartas pendientes, con todas las copias (imagen, edición, acabado, idioma, estado, precio) y las unidades que conservo, o «No vender». La elección se guarda en `keep_choices` con una foto de las unidades; si entran copias nuevas, la carta vuelve al aviso y sale de ventas fuertes hasta elegir. Para cada copia vendible: precio de referencia (Cardmarket de esa edición y acabado, o media de plataformas), precio sugerido `sellListDiscountBp` por debajo (3 %), neto por unidad con las tarifas de Cardmarket del comparador (un artículo por pedido), variación a 30 días y aviso «Vende pronto» (≤ −10 %) o «Puedes esperar» (≥ +10 %). Se puede copiar, marcar como publicada y exportar a CSV (datos para publicar, no la plantilla oficial de Cardmarket). **Bulk** (por debajo del umbral): conservo una copia, la más barata, salvo elección propia; lotes propuestos por color, tipo, edición o staples de Commander (rango EDHREC ≤ 3000), del tamaño `sellBulkLotSize` (25), ordenados por valor; un resto de menos de 5 se suma al lote anterior. Precio sugerido `sellBulkLotPctBp` (50 %) de la referencia; se pueden quitar y añadir cartas. Aviso de que Cardmarket solo vende sueltas. **Publicadas y vendidas** (`sale_listings`, `sale_listing_items`, migración 0008): publicar reserva las unidades; «Vendida» pide el precio real y confirmación, resta las cartas de la colección y guarda el neto; una venta cerrada es inmutable (trigger). Endpoints: `GET /api/sellable?grouping=`, `GET /api/sellable/strong.csv`, `PUT/DELETE /api/sellable/choices/:oracleId`, `GET/POST /api/sales`, `POST /api/sales/:id/sold`, `POST /api/sales/:id/cancel`. Limitación: el precio es el de NM en inglés; idioma y estado se ajustan a mano.
- 2.2 (13/12/2026): APP-19. Conector MCP local `mtg-app` (sección 7) y ajuste `aiMode` (`claude` por defecto, `api` opcional). En modo Claude, Mayores variaciones, Resúmenes, Chat y Escenarios muestran «… en Claude», que copia la instrucción, y «Ya está: ver resultado». `npm run mcp:config` imprime la configuración de la app de escritorio de Claude y el comando de Claude Code.
- 2.1 (11/12/2026): Ajustes editables en Realidad › Datos y ajustes (`GET/PATCH /api/settings`, lista cerrada): límite mensual de IA (D3), modelo, umbral de resaltado (D7) y precio mínimo guardado (D8). `aiOnlyOnDirectOrder` no se puede cambiar.
- 2.0 (11/12/2026): APP-17. Chat y escenarios (F4), solo por orden directa con coste previo y límite D3. Chat en streaming (SSE) con herramientas: colección, precios e historial por nombre, simulaciones y acierto de predicciones, y búsqueda en la API de Scryfall (cabeceras propias, pausa de 120 ms, como mucho 2 páginas). Conversaciones guardadas en `chat_threads` y `chat_messages` con las herramientas usadas y su coste; botón para llevar una idea a una simulación. Escenarios: el modelo traduce el texto a búsquedas de Scryfall, cruza con precios y uso, y entrega cartas con dirección, motivo, fiabilidad y la búsqueda que lo justifica; el servidor descarta las cartas que citan una búsqueda no realizada o que no están en el catálogo. Se guardan en `scenarios` y se pueden convertir en predicciones (origen `scenario`, 6 semanas, ±10 %). Endpoints: `GET /api/chat/estimate`, `GET/DELETE /api/chat/threads[/:id]`, `POST /api/chat/messages`, `GET/POST /api/scenarios`, `POST /api/scenarios/:id/predictions`.
- 1.9 (11/12/2026): APP-18. Planificador local, copias con rotación, restauración probada y panel de trabajos (sección 8). `GET /api/jobs` y `POST /api/jobs/:id/run`.
- 1.8 (11/12/2026): APP-15. Especulación (F2): sección 6.5. `POST /api/speculation/backtest` (cálculo local bajo demanda), `GET /api/speculation` (último backtesting por horizonte, predicciones guardadas y acierto por origen; resuelve las vencidas), `GET /api/speculation/card/:cardId` y `POST /api/speculation/predictions`.
- 1.7 (11/12/2026): APP-14. Simulaciones (F1): `POST /api/simulations` registra una compra o venta imaginaria inmutable (triggers de la migración 0007; solo se anota con `POST /api/simulations/:id/notes`) y elige al azar una carta de control con precio entre el 80 % y el 120 % del de la operación. Al abrir la sección (`GET /api/simulations`) se evalúan los horizontes vencidos (2, 6 y 12 semanas) con el precio guardado de esa fecha (hasta 4 días antes), descontando las tarifas de la plataforma (APP-16). Compra: neto de vender ahora − lo pagado. Venta: neto cobrado − neto de vender ahora. El control se escala al mismo importe. Panel: neto total y por estrategia, acierto y porcentaje de veces que se bate al control.
- 1.6 (11/12/2026): APP-16. Comparador de plataformas (F3): las tarifas viven en `platforms` (migración 0006 con fuente y fecha de verificación del 11/12/2026: Cardmarket particular 5 % con tope de 100 € por artículo; eBay España particular 0 % según eBay, pendiente de confirmar; TCGplayer 10,75 % + 2,5 % + 0,30 $, no práctica desde España; Card Kingdom recompra sin comisión pero envío DDP a EE. UU., no práctica; venta local al 80 % del precio de Cardmarket). Todo es editable desde la app (`PATCH /api/platforms/:id`) y se avisa a los 90 días sin verificar. Ingreso neto = precio esperado − comisión por artículo (con tope) − cobro del pago − tarifa fija − envío − impuestos. Listas en `trade_lists`; `GET /api/trade-lists/:id/compare` da la mejor plataforma por carta y para la lista completa (un pedido).
- 1.5 (11/12/2026): APP-13. Resúmenes (R8): `GET /api/summaries` genera solas, sin IA ni descargas, las cifras semanales y mensuales que falten (variaciones del mercado y de la colección, valor según las revisiones del periodo, cartas que suben en Commander, arquetipos); `POST /api/summaries` crea uno de semana, mes o medio año bajo demanda. `POST /api/summaries/:id/analysis` con `confirm=true` redacta el análisis con IA a partir solo de esas cifras (coste previo y límite de D3); las recomendaciones solo pueden referirse a cartas de los datos y se guardan en `predictions` (origen `summary`) con precio de partida y fecha de vencimiento. Las cifras del texto que no salen de los datos se detectan y se muestran como no verificadas. Aviso visible de que no es asesoramiento financiero.
- 1.4 (11/12/2026): APP-12. Sección 6.4 con la investigación de fuentes de uso. Implementado: rango EDHREC desde los datos de Scryfall en cada actualización del catálogo e importación manual de cuotas de arquetipos y uso de cartas. `GET /api/usage/rising` (cartas que más suben en popularidad de Commander en 7, 30 o 180 días), `GET /api/usage/archetypes` (última cuota y cambio), `GET /api/usage/card/:oracleId` y `POST /api/usage/import`. La explicación de variaciones (APP-09) usa estos datos con la herramienta `get_usage_trend`.
- 1.3 (11/12/2026): APP-11. Proxies a comprar (R6): `GET /api/proxies?sort=priority|saving|price|name` con totales (coste actual, coste a precio objetivo, cartas sin precio y bajo objetivo), `POST`, `PATCH`, `DELETE ?confirm=true`, `POST /api/proxies/:id/purchased` (crea la entrada en la colección con el precio de compra, desactiva sus alertas y la saca de la lista) e importación de listas en texto (`/api/proxies/import/preview` y `/api/proxies/import`), que añade solo las cartas que no tengo ni están ya en la lista y reconoce cartas de dos caras por su primera cara. El precio objetivo crea una alerta `below_price` que evalúa el motor de APP-10. Se muestra el precio de cada plataforma de la edición preferida o, si no hay, de la edición normal más barata.
- 1.2 (11/12/2026): APP-10. Favoritos (R5): estrella por acabado en «Buscar cartas»; `GET/POST /api/favorites`, `PATCH` (notas) y `DELETE /api/favorites/:cardId/:finish?confirm=true` (borra también sus alertas). Guarda el precio al añadir y muestra la variación desde entonces. Alertas en `alerts`: variación de ±N % desde que se añadió, bajar de o superar un precio; se evalúan con los precios guardados al consultar `GET /api/alerts/triggered`, se anota la primera vez que saltan y se rearman cuando dejan de cumplirse. La barra superior muestra cuántas se cumplen. Los favoritos ya entraban en las revisiones (APP-08).
- 1.1 (11/12/2026): APP-09. Mayores variaciones (R4): `GET /api/movers?window=7|30|180&scope=market|collection&minCents=` calcula con `price_history` el cambio entre el último día y el día guardado más reciente que tenga al menos la antigüedad de la ventana (mismo tipo de precio en ambos días). «Posible explicación»: `GET /api/explanations/estimate` (coste previo), `POST /api/explanations` con `confirm=true`, modelo `claude-haiku-5-5`, herramientas solo locales (historial, catálogo con legalidades y reimpresiones anunciadas, contexto de mercado y de la edición), hipótesis con evidencia y fiabilidad (confirmado, probable, posible; sin evidencia baja a posible), «sin explicación clara» si no hay datos. Cada explicación se guarda con fecha y coste en `explanations` y `ai_usage`. El límite mensual (2 €) bloquea la llamada antes de hacerla (respuesta 402). Pendiente: búsqueda web de noticias y spoilers (desactivada para no gastar) y datos de uso de APP-12.
- 1.0 (11/12/2026): APP-08. Revisión de precios (R3): `POST /api/reviews` crea una revisión inmutable (triggers de la migración 0005) con colección, favoritos y proxies, usando solo datos ya descargados; `GET /api/reviews/:id?against=` compara con la anterior o con otra; `GET /api/reviews/card/:cardId` da el historial por carta; `GET /api/reviews/export.csv` exporta todo. Las variaciones comparan el mismo tipo de precio en ambas revisiones (Cardmarket si las dos lo tienen; si no, la media) y se resaltan desde 1 € por unidad (D7). Proxies sin edición preferida: se revisa la edición normal más barata.
- 0.9 (10/12/2026): APP-07 (parte ManaBox). Importación del CSV de ManaBox: `POST /api/import/manabox/preview` y `/commit` (modos añadir y reemplazar; reemplazar solo borra lo importado antes de ManaBox). Identifica por Scryfall ID o set y número; las filas con problema se listan y no se importan. Pendiente: Delver Lens, Moxfield, Deckbox y CSV genérico con mapeo de columnas.
- 0.8 (10/12/2026): APP-06. Colección (R1): API `GET/POST /api/collection`, `PATCH` y `DELETE /api/collection/:id` (el borrado exige `confirm=true`); filtros por nombre, color, set, rareza, formato y precio; valor con los dos precios de D1 y plusvalía solo sobre cartas con precio de compra en euros; tabla virtualizada y cuadrícula. La edición completa de una entrada se hace en un diálogo (cantidad, acabado, estado, idioma y precio de compra).
- 0.7 (10/12/2026): APP-05. Navegación Realidad / Ficción con todas las secciones (las pendientes muestran «En construcción»), sistema de diseño (`docs/design-system.md`), transiciones con GSAP y gráfico de precio.
- 0.6 (10/12/2026): D8 revisada (solo cartas de 1 € o más), D9 (sin descargas automáticas), botones de actualización y buscador provisional en la web (migración 0004).
- 0.5 (10/12/2026): APP-04. Precios de MTGJSON, guía de Cardmarket y BCE; `price_daily` se sustituye por `price_latest` y `price_history` (migración 0003, decisión D8).
- 0.4 (10/12/2026): APP-03. Catálogo desde Scryfall, búsqueda tolerante a erratas y tablas `card_names`, `card_names_fts` y `sync_state` (migración 0002).
- 0.3 (10/12/2026): APP-02. Migraciones en SQL (`apps/server/migrations`) con un ejecutor propio; los tipos de Drizzle se generan desde la base de datos (`npm run db:types -w @mtg/server`).
