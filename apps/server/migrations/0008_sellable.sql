-- APP-24: cartas vendibles (ventas fuertes y bulk).

-- Elección de qué copias conservar de una carta repetida (por oracle_id).
-- Las copias se identifican por su firma «card_id|finish|language|condition» y no por el id de la fila,
-- porque la importación de ManaBox en modo reemplazo vuelve a crear las filas.
CREATE TABLE keep_choices (
  oracle_id  TEXT PRIMARY KEY,
  no_sell    INTEGER NOT NULL DEFAULT 0 CHECK (no_sell IN (0, 1)),
  kept       TEXT NOT NULL DEFAULT '{}',  -- JSON {firma: unidades que conservo}
  snapshot   TEXT NOT NULL DEFAULT '{}',  -- JSON {firma: unidades que tenía al elegir}
  decided_at TEXT NOT NULL
);

-- Publicaciones (carta suelta o lote) y su historial de ventas.
CREATE TABLE sale_listings (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('single', 'lot')),
  title       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('listed', 'sold', 'cancelled')),
  platform_id TEXT REFERENCES platforms(id),
  ask_cents   INTEGER CHECK (ask_cents IS NULL OR ask_cents >= 0),
  sold_cents  INTEGER CHECK (sold_cents IS NULL OR sold_cents >= 0),
  net_cents   INTEGER,
  created_at  TEXT NOT NULL,
  sold_at     TEXT
);
CREATE INDEX idx_sale_listings_status ON sale_listings(status);

CREATE TABLE sale_listing_items (
  listing_id INTEGER NOT NULL REFERENCES sale_listings(id) ON DELETE CASCADE,
  card_id    TEXT NOT NULL REFERENCES cards(id),
  finish     TEXT NOT NULL CHECK (finish IN ('nonfoil', 'foil', 'etched')),
  condition  TEXT NOT NULL,
  language   TEXT NOT NULL,
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  ref_cents  INTEGER,
  PRIMARY KEY (listing_id, card_id, finish, condition, language)
);

-- Una venta cerrada no se reescribe.
CREATE TRIGGER sale_listings_sold_immutable BEFORE UPDATE ON sale_listings
WHEN OLD.status = 'sold'
BEGIN
  SELECT RAISE(ABORT, 'Una venta registrada no se puede modificar');
END;
