-- APP-03: búsqueda local de cartas y estado de sincronización de fuentes externas.

-- Un nombre por carta (oracle_id). norm_name está normalizado: minúsculas, sin tildes,
-- ligaduras expandidas (Æ -> ae) y sin signos, para que la búsqueda tolere variaciones.
CREATE TABLE card_names (
  oracle_id TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  norm_name TEXT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('card', 'token', 'art_series', 'other'))
);

-- Índice de texto completo por trigramas: permite encontrar nombres con erratas.
-- Se reconstruye después de cada importación del catálogo.
CREATE VIRTUAL TABLE card_names_fts USING fts5(
  norm_name,
  content = 'card_names',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

-- Estado de cada fuente externa (Scryfall, MTGJSON, Cardmarket...).
CREATE TABLE sync_state (
  source            TEXT PRIMARY KEY,
  remote_updated_at TEXT,          -- fecha de actualización que publica la fuente
  local_file        TEXT,          -- archivo descargado
  imported_at       TEXT,          -- última importación completa
  detail            TEXT           -- JSON con estadísticas
);
