import { createReadStream } from 'node:fs';
import { streamArray } from 'stream-json/streamers/stream-array.js';
import type { Db } from '../db/connection.js';
import { recordEdhrecRanks } from '../usage/service.js';
import { type CardKind, cardKind, mapCard, type ScryfallCard } from './mapCard.js';
import { normalizeName } from './normalize.js';

export interface ImportStats {
  read: number;
  imported: number;
  skipped: number;
  names: number;
  ms: number;
}

const BATCH_SIZE = 1000;

const UPSERT_SQL = `
INSERT INTO cards (
  id, oracle_id, name, printed_name, lang, set_code, set_name, collector_number, rarity, layout,
  type_line, mana_cost, color_identity, finishes, legalities, reserved, released_at, image_uris,
  cardmarket_id, tcgplayer_id, updated_at
) VALUES (
  @id, @oracle_id, @name, @printed_name, @lang, @set_code, @set_name, @collector_number, @rarity, @layout,
  @type_line, @mana_cost, @color_identity, @finishes, @legalities, @reserved, @released_at, @image_uris,
  @cardmarket_id, @tcgplayer_id, @updated_at
)
ON CONFLICT(id) DO UPDATE SET
  oracle_id = excluded.oracle_id,
  name = excluded.name,
  printed_name = excluded.printed_name,
  lang = excluded.lang,
  set_code = excluded.set_code,
  set_name = excluded.set_name,
  collector_number = excluded.collector_number,
  rarity = excluded.rarity,
  layout = excluded.layout,
  type_line = excluded.type_line,
  mana_cost = excluded.mana_cost,
  color_identity = excluded.color_identity,
  finishes = excluded.finishes,
  legalities = excluded.legalities,
  reserved = excluded.reserved,
  released_at = excluded.released_at,
  image_uris = excluded.image_uris,
  cardmarket_id = excluded.cardmarket_id,
  tcgplayer_id = excluded.tcgplayer_id,
  updated_at = excluded.updated_at
`;
// mtgjson_uuid no se toca: lo rellena el conector de precios (APP-04).

interface NameEntry {
  name: string;
  kind: CardKind;
  english: boolean;
}

/**
 * Importa un archivo de bulk data de Scryfall (un array JSON) leyéndolo en streaming,
 * para no cargar en memoria cientos de MB.
 */
export async function importScryfallFile(
  db: Db,
  filePath: string,
  onProgress?: (read: number) => void,
): Promise<ImportStats> {
  const started = Date.now();
  const now = new Date().toISOString();
  const upsert = db.prepare(UPSERT_SQL);
  const addKey = db.prepare('INSERT OR IGNORE INTO card_keys (card_id) VALUES (?)');
  const writeBatch = db.transaction((rows: ReturnType<typeof mapCard>[]) => {
    for (const row of rows) {
      if (!row) continue;
      upsert.run(row);
      addKey.run(row.id);
    }
  });

  const names = new Map<string, NameEntry>();
  // APP-12: rango EDHREC por carta (el mejor de sus ediciones) para las tendencias de uso.
  const ranks = new Map<string, number>();
  let batch: ReturnType<typeof mapCard>[] = [];
  let read = 0;
  let imported = 0;
  let skipped = 0;

  const stream = createReadStream(filePath).pipe(streamArray.withParserAsStream());
  for await (const item of stream as AsyncIterable<{ value: ScryfallCard }>) {
    read++;
    const card = item.value;
    const row = mapCard(card, now);
    if (!row) {
      skipped++;
      continue;
    }
    batch.push(row);
    imported++;
    const rank = (card as { edhrec_rank?: unknown }).edhrec_rank;
    if (typeof rank === 'number' && rank > 0) {
      const prev = ranks.get(row.oracle_id);
      if (prev === undefined || rank < prev) ranks.set(detach(row.oracle_id), rank);
    }

    // Para el buscador, un nombre por oracle_id; se prefiere la versión en inglés.
    const current = names.get(row.oracle_id);
    const english = row.lang === 'en';
    if (!current || (english && !current.english)) {
      // Las cadenas del parser pueden ser trozos de bloques de texto enormes: copiarlas evita
      // que el mapa retenga el archivo entero en memoria.
      names.set(detach(row.oracle_id), {
        name: detach(row.name),
        kind: cardKind(row.layout),
        english,
      });
    }

    if (batch.length >= BATCH_SIZE) {
      writeBatch(batch);
      batch = [];
      onProgress?.(read);
    }
  }
  if (batch.length > 0) writeBatch(batch);

  rebuildNameIndex(db, names);
  recordEdhrecRanks(db, ranks, now.slice(0, 10));

  return { read, imported, skipped, names: names.size, ms: Date.now() - started };
}

/** Copia independiente de una cadena (evita retener la cadena original de la que se extrajo). */
function detach(value: string): string {
  return Buffer.from(value, 'utf8').toString('utf8');
}

function rebuildNameIndex(db: Db, names: Map<string, NameEntry>): void {
  const upsertName = db.prepare(`
    INSERT INTO card_names (oracle_id, name, norm_name, kind) VALUES (?, ?, ?, ?)
    ON CONFLICT(oracle_id) DO UPDATE SET name = excluded.name, norm_name = excluded.norm_name, kind = excluded.kind
  `);
  const rebuild = db.transaction(() => {
    for (const [oracleId, entry] of names) {
      upsertName.run(oracleId, entry.name, normalizeName(entry.name), entry.kind);
    }
    db.exec("INSERT INTO card_names_fts(card_names_fts) VALUES ('rebuild')");
  });
  rebuild();
}
