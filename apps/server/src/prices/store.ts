import type { Db } from '../db/connection.js';
import { computeD1, dayNumber, FINISH_CODE, type Finish, type SourcePrice } from './compute.js';
import { usdPerEurOn } from './fx.js';

export interface LatestRow {
  cardId: string;
  finish: Finish;
  sourceId: string;
  priceType: string;
  date: string;
  amountCents: number;
  currency: string;
}

export function loadWeights(db: Db): Record<string, number> {
  const rows = db.prepare('SELECT id, weight FROM price_sources').all() as Array<{
    id: string;
    weight: number;
  }>;
  return Object.fromEntries(rows.map((r) => [r.id, r.weight]));
}

function readSetting<T>(db: Db, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? (JSON.parse(row.value) as T) : fallback;
}

/** Cartas que sigo (colección, favoritos y proxies): siempre guardan historial. */
export function trackedCardIds(db: Db): Set<string> {
  const rows = db
    .prepare(
      `SELECT card_id AS id FROM collection_items
       UNION SELECT card_id FROM favorites
       UNION SELECT preferred_card_id FROM proxy_wishlist WHERE preferred_card_id IS NOT NULL
       UNION SELECT c.id FROM proxy_wishlist p JOIN cards c ON c.oracle_id = p.oracle_id`,
    )
    .all() as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

/** Clave entera de cada carta para el historial (se crea si falta). */
export function cardKeyResolver(db: Db): (cardId: string) => number {
  const cache = new Map<string, number>();
  for (const row of db.prepare('SELECT key, card_id FROM card_keys').all() as Array<{
    key: number;
    card_id: string;
  }>) {
    cache.set(row.card_id, row.key);
  }
  const insert = db.prepare('INSERT OR IGNORE INTO card_keys (card_id) VALUES (?)');
  const select = db.prepare('SELECT key FROM card_keys WHERE card_id = ?');
  return (cardId: string) => {
    let key = cache.get(cardId);
    if (key === undefined) {
      insert.run(cardId);
      key = (select.get(cardId) as { key: number }).key;
      cache.set(cardId, key);
    }
    return key;
  };
}

export function replaceLatestForSources(db: Db, sourceIds: string[]): void {
  const del = db.prepare('DELETE FROM price_latest WHERE source_id = ?');
  db.transaction(() => {
    for (const id of sourceIds) del.run(id);
  })();
}

export function latestWriter(db: Db): (rows: LatestRow[]) => void {
  const upsert = db.prepare(
    `INSERT INTO price_latest (card_id, finish, source_id, price_type, date, amount_cents, currency)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(card_id, finish, source_id, price_type) DO UPDATE SET
       date = excluded.date, amount_cents = excluded.amount_cents, currency = excluded.currency`,
  );
  return db.transaction((rows: LatestRow[]) => {
    for (const r of rows) {
      upsert.run(r.cardId, r.finish, r.sourceId, r.priceType, r.date, r.amountCents, r.currency);
    }
  });
}

export interface HistoryContext {
  weights: Record<string, number>;
  tracked: Set<string>;
  minCents: number;
  keyOf: (cardId: string) => number;
}

export function historyContext(db: Db): HistoryContext {
  return {
    weights: loadWeights(db),
    tracked: trackedCardIds(db),
    minCents: readSetting(db, 'historyMinCents', 25),
    keyOf: cardKeyResolver(db),
  };
}

/** Decide si una fila de historial merece guardarse (decisión D8). */
export function shouldKeepHistory(
  ctx: HistoryContext,
  cardId: string,
  cardmarketCents: number | null,
  platformAvgCents: number | null,
): boolean {
  if (cardmarketCents === null && platformAvgCents === null) return false;
  if (ctx.tracked.has(cardId)) return true;
  return Math.max(cardmarketCents ?? 0, platformAvgCents ?? 0) >= ctx.minCents;
}

/**
 * Calcula los dos precios de D1 de cada carta y acabado a partir de price_latest
 * y los guarda en price_history con la fecha indicada (sobrescribe ese día).
 */
export function recordHistoryFromLatest(db: Db, asOfDate: string): number {
  const ctx = historyContext(db);
  const usdPerEur = usdPerEurOn(db, asOfDate);
  const day = dayNumber(asOfDate);
  const upsert = db.prepare(
    `INSERT INTO price_history (card_key, finish, day, cardmarket_cents, platform_avg_cents)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(card_key, finish, day) DO UPDATE SET
       cardmarket_cents = excluded.cardmarket_cents, platform_avg_cents = excluded.platform_avg_cents`,
  );
  const rows = db
    .prepare(
      `SELECT card_id, finish, source_id, price_type, amount_cents, currency
       FROM price_latest ORDER BY card_id, finish`,
    )
    .iterate() as IterableIterator<{
    card_id: string;
    finish: Finish;
    source_id: string;
    price_type: string;
    amount_cents: number;
    currency: string;
  }>;

  let written = 0;
  let pending: Array<[string, number, number, number | null, number | null]> = [];
  const flush = db.transaction((batch: typeof pending) => {
    for (const [cardId, finish, d, cm, avg] of batch)
      upsert.run(ctx.keyOf(cardId), finish, d, cm, avg);
  });

  let currentKey = '';
  let currentCard = '';
  let currentFinish: Finish = 'nonfoil';
  let group: SourcePrice[] = [];
  const closeGroup = () => {
    if (group.length === 0) return;
    const d1 = computeD1(group, usdPerEur, ctx.weights);
    if (shouldKeepHistory(ctx, currentCard, d1.cardmarketCents, d1.platformAvgCents)) {
      pending.push([
        currentCard,
        FINISH_CODE[currentFinish],
        day,
        d1.cardmarketCents,
        d1.platformAvgCents,
      ]);
      written++;
    }
    group = [];
  };

  // La lectura queda abierta mientras se itera, así que las escrituras se hacen al final.
  for (const row of rows) {
    const key = `${row.card_id}|${row.finish}`;
    if (key !== currentKey) {
      closeGroup();
      currentKey = key;
      currentCard = row.card_id;
      currentFinish = row.finish;
    }
    group.push({
      sourceId: row.source_id,
      priceType: row.price_type,
      amountCents: row.amount_cents,
      currency: row.currency,
    });
  }
  closeGroup();

  for (let i = 0; i < pending.length; i += 5000) {
    flush(pending.slice(i, i + 5000));
  }
  pending = [];
  return written;
}
