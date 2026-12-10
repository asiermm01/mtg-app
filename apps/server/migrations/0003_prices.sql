-- APP-04: almacenamiento de precios en dos niveles (decisión D8 de SPEC.md).
--
-- price_latest: detalle completo del último día de cada fuente (todas las métricas).
-- price_history: una fila por carta, acabado y día con los dos precios de D1 en EUR,
--   con claves enteras para que un año de historial ocupe poco.
-- La tabla price_daily de 0001 estaba vacía y se sustituye por estas dos.

DROP TABLE price_daily;

-- Clave entera estable para cada carta (INTEGER PRIMARY KEY no cambia con VACUUM).
CREATE TABLE card_keys (
  key     INTEGER PRIMARY KEY,
  card_id TEXT NOT NULL UNIQUE REFERENCES cards(id)
);
INSERT INTO card_keys (card_id) SELECT id FROM cards;

-- Correspondencia entre los uuid de MTGJSON y las cartas de Scryfall.
CREATE TABLE mtgjson_map (
  uuid    TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id)
);
CREATE INDEX idx_mtgjson_map_card ON mtgjson_map(card_id);

CREATE TABLE price_latest (
  card_id      TEXT NOT NULL REFERENCES cards(id),
  finish       TEXT NOT NULL CHECK (finish IN ('nonfoil', 'foil', 'etched')),
  source_id    TEXT NOT NULL REFERENCES price_sources(id),
  price_type   TEXT NOT NULL,    -- trend, avg, low, avg1, avg7, avg30, retail, buylist
  date         TEXT NOT NULL,    -- fecha del dato según la fuente
  amount_cents INTEGER NOT NULL,
  currency     TEXT NOT NULL,
  PRIMARY KEY (card_id, finish, source_id, price_type)
) WITHOUT ROWID;

CREATE TABLE price_history (
  card_key           INTEGER NOT NULL REFERENCES card_keys(key),
  finish             INTEGER NOT NULL,  -- 0 normal, 1 foil, 2 etched
  day                INTEGER NOT NULL,  -- días desde 1970-01-01
  cardmarket_cents   INTEGER,           -- D1: referencia de Cardmarket en EUR
  platform_avg_cents INTEGER,           -- D1: media de plataformas en EUR
  PRIMARY KEY (card_key, finish, day)
) WITHOUT ROWID;
CREATE INDEX idx_price_history_day ON price_history(day);

-- Fuentes de precio. weight: peso en la media de plataformas (D1).
INSERT INTO price_sources (id, name, currency, kind, weight, terms_url, terms_notes) VALUES
  ('cardmarket_guide', 'Cardmarket (guía de precios)', 'EUR', 'retail', 1,
   'https://www.cardmarket.com', 'Descarga diaria pública para usuarios. Solo uso personal; no se redistribuye.'),
  ('mtgjson_cardmarket', 'Cardmarket (vía MTGJSON)', 'EUR', 'retail', 0,
   'https://mtgjson.com/license/', 'MIT. Respaldo de la guía y fuente del historial inicial.'),
  ('mtgjson_tcgplayer', 'TCGplayer (vía MTGJSON)', 'USD', 'retail', 1,
   'https://mtgjson.com/license/', 'MIT. Precios de EE. UU., orientativos desde España.'),
  ('mtgjson_cardkingdom', 'Card Kingdom (vía MTGJSON)', 'USD', 'retail', 1,
   'https://mtgjson.com/license/', 'MIT. Incluye precio de recompra (buylist).'),
  ('mtgjson_cardsphere', 'Cardsphere (vía MTGJSON)', 'USD', 'retail', 1,
   'https://mtgjson.com/license/', 'MIT.'),
  ('mtgjson_manapool', 'Mana Pool (vía MTGJSON)', 'USD', 'retail', 1,
   'https://mtgjson.com/license/', 'MIT.');

-- Ajuste de D8: precio mínimo para guardar historial de una carta que no sigo.
INSERT OR IGNORE INTO settings (key, value) VALUES ('historyMinCents', '25');
