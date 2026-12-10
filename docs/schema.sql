-- App MTG: Realidad y Ficción — esquema SQLite (borrador APP-01)
-- Dinero en céntimos enteros (*_cents). Comisiones en puntos básicos (*_bp, 100 = 1 %).
-- Fechas en ISO 8601 (TEXT). Booleanos como INTEGER 0/1.
-- APP-02 lo traduce a Drizzle ORM y genera la migración inicial.
-- ATENCIÓN: es el esquema inicial. El vigente es la suma de apps/server/migrations/
-- (por ejemplo, price_daily se sustituyó por price_latest y price_history en 0003).

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------
-- Catálogo (APP-03)
-- ---------------------------------------------------------------
CREATE TABLE cards (
  id               TEXT PRIMARY KEY,          -- id de Scryfall (impresión concreta)
  oracle_id        TEXT NOT NULL,             -- agrupa todas las impresiones
  name             TEXT NOT NULL,
  printed_name     TEXT,
  lang             TEXT NOT NULL DEFAULT 'en',
  set_code         TEXT NOT NULL,
  set_name         TEXT NOT NULL,
  collector_number TEXT NOT NULL,
  rarity           TEXT NOT NULL,
  layout           TEXT NOT NULL,
  type_line        TEXT,
  mana_cost        TEXT,
  color_identity   TEXT NOT NULL DEFAULT '[]', -- JSON
  finishes         TEXT NOT NULL DEFAULT '[]', -- JSON: nonfoil, foil, etched
  legalities       TEXT NOT NULL DEFAULT '{}', -- JSON
  reserved         INTEGER NOT NULL DEFAULT 0,
  released_at      TEXT,
  image_uris       TEXT,                       -- JSON (incluye caras de cartas dobles)
  mtgjson_uuid     TEXT,
  cardmarket_id    INTEGER,
  tcgplayer_id     INTEGER,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_cards_oracle ON cards(oracle_id);
CREATE INDEX idx_cards_name ON cards(name);
CREATE INDEX idx_cards_set_number ON cards(set_code, collector_number);
CREATE INDEX idx_cards_mtgjson ON cards(mtgjson_uuid);
CREATE INDEX idx_cards_cardmarket ON cards(cardmarket_id);

-- ---------------------------------------------------------------
-- Precios de mercado (APP-04)
-- ---------------------------------------------------------------
CREATE TABLE price_sources (
  id          TEXT PRIMARY KEY,   -- cardmarket_guide, mtgjson_cardmarket, mtgjson_tcgplayer, mtgjson_cardkingdom, mtgjson_cardsphere
  name        TEXT NOT NULL,
  currency    TEXT NOT NULL,      -- EUR | USD
  kind        TEXT NOT NULL CHECK (kind IN ('retail', 'buylist')),
  weight      INTEGER NOT NULL DEFAULT 0, -- peso en el precio de mercado (D1)
  terms_url   TEXT,
  terms_notes TEXT
);

CREATE TABLE price_daily (
  card_id      TEXT NOT NULL REFERENCES cards(id),
  finish       TEXT NOT NULL CHECK (finish IN ('nonfoil', 'foil', 'etched')),
  source_id    TEXT NOT NULL REFERENCES price_sources(id),
  date         TEXT NOT NULL,    -- YYYY-MM-DD
  price_type   TEXT NOT NULL,    -- trend, avg1, avg7, avg30, low, market, buylist
  amount_cents INTEGER NOT NULL,
  currency     TEXT NOT NULL,
  PRIMARY KEY (card_id, finish, source_id, date, price_type)
);
CREATE INDEX idx_price_daily_date ON price_daily(date);

CREATE TABLE fx_rates (
  date  TEXT NOT NULL,
  base  TEXT NOT NULL,           -- USD
  quote TEXT NOT NULL,           -- EUR
  rate  REAL NOT NULL,           -- 1 base = rate quote (BCE)
  PRIMARY KEY (date, base, quote)
);

-- ---------------------------------------------------------------
-- Colección e importación (APP-06, APP-07)
-- ---------------------------------------------------------------
CREATE TABLE collection_items (
  id                   INTEGER PRIMARY KEY,
  card_id              TEXT NOT NULL REFERENCES cards(id),
  quantity             INTEGER NOT NULL CHECK (quantity > 0),
  finish               TEXT NOT NULL CHECK (finish IN ('nonfoil', 'foil', 'etched')),
  condition            TEXT NOT NULL DEFAULT 'NM' CHECK (condition IN ('MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO')),
  language             TEXT NOT NULL DEFAULT 'en',
  purchase_price_cents INTEGER,
  purchase_currency    TEXT,
  purchase_date        TEXT,
  source               TEXT NOT NULL DEFAULT 'manual', -- manual | csv:manabox | csv:delver | ...
  import_batch_id      INTEGER REFERENCES import_batches(id),
  notes                TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX idx_collection_card ON collection_items(card_id);

CREATE TABLE import_batches (
  id           INTEGER PRIMARY KEY,
  filename     TEXT NOT NULL,
  format       TEXT NOT NULL,    -- manabox, delver, moxfield, deckbox, generic
  mode         TEXT NOT NULL CHECK (mode IN ('add', 'replace')),
  status       TEXT NOT NULL CHECK (status IN ('preview', 'committed', 'discarded')),
  column_map   TEXT,             -- JSON
  created_at   TEXT NOT NULL,
  committed_at TEXT
);

CREATE TABLE import_rows (
  id         INTEGER PRIMARY KEY,
  batch_id   INTEGER NOT NULL REFERENCES import_batches(id),
  row_number INTEGER NOT NULL,
  raw        TEXT NOT NULL,      -- JSON de la fila original
  status     TEXT NOT NULL CHECK (status IN ('matched', 'ambiguous', 'error', 'skipped')),
  card_id    TEXT REFERENCES cards(id),
  candidates TEXT,               -- JSON con posibles cartas si es ambigua
  message    TEXT
);
CREATE INDEX idx_import_rows_batch ON import_rows(batch_id);

-- ---------------------------------------------------------------
-- Revisiones de precio (APP-08) — inmutables
-- ---------------------------------------------------------------
CREATE TABLE price_checks (
  id                INTEGER PRIMARY KEY,
  created_at        TEXT NOT NULL,
  scope             TEXT NOT NULL,     -- JSON: colección, favoritos, proxies
  data_date         TEXT NOT NULL,     -- fecha de los precios usados
  sources           TEXT NOT NULL,     -- JSON
  total_cardmarket_cents   INTEGER NOT NULL, -- D1: valor con la tendencia de Cardmarket
  total_platform_avg_cents INTEGER NOT NULL, -- D1: valor con la media de plataformas
  unpriced_count    INTEGER NOT NULL DEFAULT 0, -- D5: excluidas y listadas aparte
  note              TEXT
);

CREATE TABLE price_check_items (
  check_id          INTEGER NOT NULL REFERENCES price_checks(id),
  card_id           TEXT NOT NULL REFERENCES cards(id),
  finish            TEXT NOT NULL,
  in_collection_qty INTEGER NOT NULL DEFAULT 0,
  is_favorite       INTEGER NOT NULL DEFAULT 0,
  is_proxy          INTEGER NOT NULL DEFAULT 0,
  cardmarket_cents   INTEGER,          -- D1; NULL si no hay precio (D5)
  platform_avg_cents INTEGER,          -- D1; media en EUR de las fuentes de venta
  per_source        TEXT NOT NULL,     -- JSON con el precio de cada fuente
  PRIMARY KEY (check_id, card_id, finish)
);

-- ---------------------------------------------------------------
-- Favoritos, proxies y alertas (APP-10, APP-11)
-- ---------------------------------------------------------------
CREATE TABLE favorites (
  card_id             TEXT NOT NULL REFERENCES cards(id),
  finish              TEXT NOT NULL DEFAULT 'nonfoil',
  added_at            TEXT NOT NULL,
  price_at_add_cents  INTEGER,
  note                TEXT,
  PRIMARY KEY (card_id, finish)
);

CREATE TABLE proxy_wishlist (
  id                 INTEGER PRIMARY KEY,
  oracle_id          TEXT NOT NULL,          -- la carta que necesito (D6)
  preferred_card_id  TEXT REFERENCES cards(id),
  deck_name          TEXT,
  priority           INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),
  target_price_cents INTEGER,
  added_at           TEXT NOT NULL,
  purchased_at       TEXT,
  collection_item_id INTEGER REFERENCES collection_items(id)
);

CREATE TABLE alerts (
  id                 INTEGER PRIMARY KEY,
  target_type        TEXT NOT NULL CHECK (target_type IN ('favorite', 'proxy')),
  target_ref         TEXT NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('change_pct', 'below_price', 'above_price')),
  threshold          INTEGER NOT NULL,       -- % entero o céntimos según kind
  active             INTEGER NOT NULL DEFAULT 1,
  last_triggered_at  TEXT
);

-- ---------------------------------------------------------------
-- Explicaciones de variaciones (APP-09)
-- ---------------------------------------------------------------
CREATE TABLE explanations (
  id               INTEGER PRIMARY KEY,
  card_id          TEXT NOT NULL REFERENCES cards(id),
  finish           TEXT NOT NULL,
  window_days      INTEGER NOT NULL,
  change_pct_bp    INTEGER NOT NULL,
  created_at       TEXT NOT NULL,
  hypotheses       TEXT NOT NULL,          -- JSON [{afirmacion, evidencia[], fiabilidad}]
  tools_used       TEXT NOT NULL,          -- JSON
  ai_usage_id      INTEGER REFERENCES ai_usage(id)
);

-- ---------------------------------------------------------------
-- Tendencias de uso (APP-12) — fuente por decidir
-- ---------------------------------------------------------------
CREATE TABLE usage_series (
  oracle_id TEXT NOT NULL,
  source    TEXT NOT NULL,
  format    TEXT NOT NULL,
  date      TEXT NOT NULL,
  metric    TEXT NOT NULL,       -- decks, inclusion_rate, rank
  value     REAL NOT NULL,
  PRIMARY KEY (oracle_id, source, format, date, metric)
);

CREATE TABLE archetype_series (
  archetype TEXT NOT NULL,
  source    TEXT NOT NULL,
  format    TEXT NOT NULL,
  date      TEXT NOT NULL,
  share     REAL NOT NULL,       -- cuota del metajuego (0-1)
  PRIMARY KEY (archetype, source, format, date)
);

-- ---------------------------------------------------------------
-- Resúmenes, escenarios y predicciones (APP-13, APP-15, APP-17)
-- ---------------------------------------------------------------
CREATE TABLE summaries (
  id           INTEGER PRIMARY KEY,
  period       TEXT NOT NULL CHECK (period IN ('week', 'month', 'half_year')),
  period_start TEXT NOT NULL,
  period_end   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  data         TEXT NOT NULL,     -- JSON con todas las cifras usadas
  narrative    TEXT,              -- texto redactado por la IA a partir de data
  ai_usage_id  INTEGER REFERENCES ai_usage(id)
);

CREATE TABLE scenarios (
  id             INTEGER PRIMARY KEY,
  created_at     TEXT NOT NULL,
  input_text     TEXT NOT NULL,
  interpretation TEXT NOT NULL,   -- JSON: búsquedas de Scryfall generadas
  results        TEXT NOT NULL,   -- JSON: cartas afectadas con evidencia
  ai_usage_id    INTEGER REFERENCES ai_usage(id)
);

CREATE TABLE model_runs (
  id            INTEGER PRIMARY KEY,
  created_at    TEXT NOT NULL,
  model_version TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('predict', 'backtest')),
  params        TEXT NOT NULL,    -- JSON
  metrics       TEXT              -- JSON: acierto, línea base, calibración
);

CREATE TABLE predictions (
  id                      INTEGER PRIMARY KEY,
  created_at              TEXT NOT NULL,
  origin                  TEXT NOT NULL CHECK (origin IN ('model', 'summary', 'scenario', 'chat', 'manual')),
  origin_ref              INTEGER,          -- id en summaries, scenarios o model_runs
  card_id                 TEXT NOT NULL REFERENCES cards(id),
  finish                  TEXT NOT NULL,
  horizon_weeks           INTEGER NOT NULL CHECK (horizon_weeks IN (2, 6, 12, 26)),
  direction               TEXT NOT NULL CHECK (direction IN ('up', 'down', 'flat')),
  threshold_pct_bp        INTEGER NOT NULL,
  probability             REAL,             -- NULL si la predicción es cualitativa
  reliability             TEXT NOT NULL CHECK (reliability IN ('confirmado', 'probable', 'posible')),
  rationale               TEXT NOT NULL,    -- JSON con evidencias
  price_at_creation_cents INTEGER NOT NULL,
  due_at                  TEXT NOT NULL,
  resolved_at             TEXT,
  outcome_price_cents     INTEGER,
  hit                     INTEGER           -- 1 acierto, 0 fallo, NULL pendiente
);
CREATE INDEX idx_predictions_due ON predictions(due_at, resolved_at);

-- ---------------------------------------------------------------
-- Plataformas, listas y simulaciones (APP-14, APP-16)
-- ---------------------------------------------------------------
CREATE TABLE platforms (
  id                  TEXT PRIMARY KEY,  -- cardmarket, cardkingdom_buylist, tcgplayer, ebay, local
  name                TEXT NOT NULL,
  currency            TEXT NOT NULL,
  commission_bp       INTEGER NOT NULL DEFAULT 0,
  fixed_fee_cents     INTEGER NOT NULL DEFAULT 0,
  payment_fee_bp      INTEGER NOT NULL DEFAULT 0,
  payment_fixed_cents INTEGER NOT NULL DEFAULT 0,
  shipping_cents      INTEGER NOT NULL DEFAULT 0,
  usable_from_spain   INTEGER NOT NULL DEFAULT 1,
  notes               TEXT,
  source_url          TEXT,
  verified_at         TEXT
);

CREATE TABLE trade_lists (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE trade_list_items (
  list_id   INTEGER NOT NULL REFERENCES trade_lists(id),
  card_id   TEXT NOT NULL REFERENCES cards(id),
  finish    TEXT NOT NULL,
  condition TEXT NOT NULL DEFAULT 'NM',
  quantity  INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (list_id, card_id, finish, condition)
);

CREATE TABLE simulated_trades (
  id                  INTEGER PRIMARY KEY,
  created_at          TEXT NOT NULL,   -- inmutable
  side                TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  card_id             TEXT NOT NULL REFERENCES cards(id),
  finish              TEXT NOT NULL,
  condition           TEXT NOT NULL,
  language            TEXT NOT NULL DEFAULT 'en',
  quantity            INTEGER NOT NULL CHECK (quantity > 0),
  price_cents         INTEGER NOT NULL,
  currency            TEXT NOT NULL DEFAULT 'EUR',
  platform_id         TEXT NOT NULL REFERENCES platforms(id),
  strategy            TEXT,
  reason              TEXT NOT NULL,
  control_card_id     TEXT REFERENCES cards(id),
  control_price_cents INTEGER
);

CREATE TABLE trade_notes (
  id         INTEGER PRIMARY KEY,
  trade_id   INTEGER NOT NULL REFERENCES simulated_trades(id),
  created_at TEXT NOT NULL,
  text       TEXT NOT NULL
);

CREATE TABLE trade_evaluations (
  trade_id                 INTEGER NOT NULL REFERENCES simulated_trades(id),
  horizon_weeks            INTEGER NOT NULL CHECK (horizon_weeks IN (2, 6, 12)),
  evaluated_at             TEXT NOT NULL,
  market_price_cents       INTEGER NOT NULL,
  net_result_cents         INTEGER NOT NULL,
  control_net_result_cents INTEGER,
  PRIMARY KEY (trade_id, horizon_weeks)
);

-- ---------------------------------------------------------------
-- Chat (APP-17)
-- ---------------------------------------------------------------
CREATE TABLE chat_threads (
  id         INTEGER PRIMARY KEY,
  title      TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE chat_messages (
  id          INTEGER PRIMARY KEY,
  thread_id   INTEGER NOT NULL REFERENCES chat_threads(id),
  role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content     TEXT NOT NULL,
  tools_used  TEXT,               -- JSON
  created_at  TEXT NOT NULL,
  ai_usage_id INTEGER REFERENCES ai_usage(id)
);

-- ---------------------------------------------------------------
-- Sistema (APP-02, APP-18)
-- ---------------------------------------------------------------
CREATE TABLE ai_usage (
  id                INTEGER PRIMARY KEY,
  created_at        TEXT NOT NULL,
  feature           TEXT NOT NULL,   -- explain, summary, scenario, chat
  model             TEXT NOT NULL,
  input_tokens      INTEGER NOT NULL,
  output_tokens     INTEGER NOT NULL,
  cost_micro_usd    INTEGER NOT NULL
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL              -- JSON
);

CREATE TABLE job_runs (
  id          INTEGER PRIMARY KEY,
  job         TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error')),
  detail      TEXT
);
CREATE INDEX idx_job_runs_job ON job_runs(job, started_at);
