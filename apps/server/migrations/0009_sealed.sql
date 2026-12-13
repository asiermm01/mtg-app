-- APP-22: rentabilidad de cajas de sobres. Configuración de sobres de MTGJSON (licencia MIT), descargada
-- solo cuando la pido (D9), cajas con precio introducido a mano y estimaciones guardadas para medir su acierto.

CREATE TABLE booster_configs (
  set_code      TEXT NOT NULL,
  booster_name  TEXT NOT NULL,            -- play, draft, set, collector, default…
  total_weight  INTEGER NOT NULL,
  packs         TEXT NOT NULL,            -- JSON [{contents: {hoja: cartas}, weight}]
  source        TEXT NOT NULL,            -- URL del archivo de MTGJSON
  data_date     TEXT,                     -- fecha de los datos según MTGJSON (meta.date)
  downloaded_at TEXT NOT NULL,
  PRIMARY KEY (set_code, booster_name)
);

CREATE TABLE booster_sheets (
  set_code         TEXT NOT NULL,
  booster_name     TEXT NOT NULL,
  sheet_name       TEXT NOT NULL,
  foil             INTEGER NOT NULL DEFAULT 0,
  total_weight     INTEGER NOT NULL,
  allow_duplicates INTEGER NOT NULL DEFAULT 0,
  fixed            INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (set_code, booster_name, sheet_name),
  FOREIGN KEY (set_code, booster_name) REFERENCES booster_configs(set_code, booster_name) ON DELETE CASCADE
);

CREATE TABLE booster_sheet_cards (
  set_code     TEXT NOT NULL,
  booster_name TEXT NOT NULL,
  sheet_name   TEXT NOT NULL,
  mtgjson_uuid TEXT NOT NULL,
  card_id      TEXT REFERENCES cards(id),  -- NULL si la carta no está en el catálogo local
  weight       INTEGER NOT NULL CHECK (weight > 0),
  PRIMARY KEY (set_code, booster_name, sheet_name, mtgjson_uuid),
  FOREIGN KEY (set_code, booster_name, sheet_name)
    REFERENCES booster_sheets(set_code, booster_name, sheet_name) ON DELETE CASCADE
);

-- Cajas que me interesan: precio introducido a mano (no hay fuente abierta fiable de producto sellado).
CREATE TABLE sealed_boxes (
  id            INTEGER PRIMARY KEY,
  set_code      TEXT NOT NULL,
  booster_name  TEXT NOT NULL,
  name          TEXT NOT NULL,
  packs_per_box INTEGER NOT NULL CHECK (packs_per_box > 0),
  created_at    TEXT NOT NULL,
  UNIQUE (set_code, booster_name)
);

CREATE TABLE sealed_box_prices (
  box_id      INTEGER NOT NULL REFERENCES sealed_boxes(id) ON DELETE CASCADE,
  recorded_at TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  source      TEXT NOT NULL,             -- de dónde saqué el precio (tienda, Cardmarket…)
  PRIMARY KEY (box_id, recorded_at)
);

-- Estimaciones guardadas: se comprueban al vencer recalculando con los precios de ese momento.
CREATE TABLE sealed_estimates (
  id                  INTEGER PRIMARY KEY,
  box_id              INTEGER NOT NULL REFERENCES sealed_boxes(id),
  created_at          TEXT NOT NULL,
  horizon_weeks       INTEGER NOT NULL CHECK (horizon_weeks IN (2, 6, 12, 26)),
  due_at              TEXT NOT NULL,
  box_price_cents     INTEGER NOT NULL,
  ev_cents            INTEGER NOT NULL,
  p10_cents           INTEGER NOT NULL,
  median_cents        INTEGER NOT NULL,
  p90_cents           INTEGER NOT NULL,
  p_profit            REAL NOT NULL,
  assumptions         TEXT NOT NULL,      -- JSON
  resolved_at         TEXT,
  outcome_ev_cents    INTEGER,
  outcome_price_cents INTEGER,
  hit                 INTEGER
);

CREATE TRIGGER sealed_estimates_immutable BEFORE UPDATE ON sealed_estimates
WHEN OLD.resolved_at IS NOT NULL OR NEW.created_at != OLD.created_at OR NEW.ev_cents != OLD.ev_cents
  OR NEW.p_profit != OLD.p_profit OR NEW.box_price_cents != OLD.box_price_cents
BEGIN
  SELECT RAISE(ABORT, 'Una estimación guardada no se puede modificar');
END;
