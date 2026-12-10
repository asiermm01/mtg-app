import type { Db } from '../db/connection.js';
import { parseCardmarketGuide } from './cardmarket.js';
import { computeD1, dayNumber, FINISH_CODE, type Finish, type SourcePrice } from './compute.js';
import { usdPerEurOn } from './fx.js';
import { flattenCardPrices, MTGJSON_PROVIDERS, streamMtgjsonPrices } from './mtgjson.js';
import {
  historyContext,
  type LatestRow,
  latestWriter,
  replaceLatestForSources,
  shouldKeepHistory,
} from './store.js';

/** uuid de MTGJSON → ids de cartas del catálogo. */
function loadMtgjsonMap(db: Db): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of db.prepare('SELECT uuid, card_id FROM mtgjson_map').all() as Array<{
    uuid: string;
    card_id: string;
  }>) {
    map.set(row.uuid, row.card_id);
  }
  return map;
}

export interface GuideImport {
  date: string;
  products: number;
  rows: number;
  unmatchedProducts: number;
}

/** Carga la guía de Cardmarket en price_latest (fuente cardmarket_guide). */
export function importCardmarketGuide(db: Db, filePath: string): GuideImport {
  const { date, prices } = parseCardmarketGuide(filePath);
  const byProduct = new Map<number, string[]>();
  for (const row of db
    .prepare('SELECT id, cardmarket_id FROM cards WHERE cardmarket_id IS NOT NULL')
    .all() as Array<{ id: string; cardmarket_id: number }>) {
    const list = byProduct.get(row.cardmarket_id) ?? [];
    list.push(row.id);
    byProduct.set(row.cardmarket_id, list);
  }

  replaceLatestForSources(db, ['cardmarket_guide']);
  const write = latestWriter(db);
  const products = new Set<number>();
  const unmatched = new Set<number>();
  let rows: LatestRow[] = [];
  let total = 0;
  for (const p of prices) {
    products.add(p.idProduct);
    const cardIds = byProduct.get(p.idProduct);
    if (!cardIds) {
      unmatched.add(p.idProduct);
      continue;
    }
    for (const cardId of cardIds) {
      rows.push({
        cardId,
        finish: p.finish,
        sourceId: 'cardmarket_guide',
        priceType: p.priceType,
        date,
        amountCents: p.amountCents,
        currency: 'EUR',
      });
    }
    if (rows.length >= 5000) {
      write(rows);
      total += rows.length;
      rows = [];
    }
  }
  write(rows);
  total += rows.length;
  return { date, products: products.size, rows: total, unmatchedProducts: unmatched.size };
}

export interface MtgjsonImport {
  date: string | null;
  uuids: number;
  unmapped: number;
  rows: number;
}

/** Carga AllPricesToday en price_latest (fuentes mtgjson_*). */
export async function importMtgjsonToday(db: Db, filePath: string): Promise<MtgjsonImport> {
  const map = loadMtgjsonMap(db);
  replaceLatestForSources(db, Object.values(MTGJSON_PROVIDERS));
  const write = latestWriter(db);
  let rows: LatestRow[] = [];
  let total = 0;
  let uuids = 0;
  let unmapped = 0;
  let maxDate: string | null = null;

  for await (const { uuid, prices } of streamMtgjsonPrices(filePath)) {
    uuids++;
    const cardId = map.get(uuid);
    if (!cardId) {
      unmapped++;
      continue;
    }
    // Si una serie trae varios días, nos quedamos con el más reciente.
    const latest = new Map<string, LatestRow>();
    for (const point of flattenCardPrices(prices)) {
      const key = `${point.finish}|${point.sourceId}|${point.priceType}`;
      const current = latest.get(key);
      if (!current || point.date > current.date) {
        latest.set(key, { cardId, ...point });
      }
      if (!maxDate || point.date > maxDate) maxDate = point.date;
    }
    rows.push(...latest.values());
    if (rows.length >= 5000) {
      write(rows);
      total += rows.length;
      rows = [];
    }
  }
  write(rows);
  total += rows.length;
  return { date: maxDate, uuids, unmapped, rows: total };
}

export interface BackfillImport {
  uuids: number;
  rows: number;
  days: number;
}

/**
 * Rellena price_history con los últimos ~90 días de AllPrices. Como no hay guía de
 * Cardmarket antigua, la referencia de esos días es el precio de Cardmarket de MTGJSON.
 * No sobrescribe días que ya existan.
 */
export async function backfillHistory(db: Db, filePath: string): Promise<BackfillImport> {
  const map = loadMtgjsonMap(db);
  const ctx = historyContext(db);
  const fxCache = new Map<string, number | null>();
  const fxFor = (date: string) => {
    if (!fxCache.has(date)) fxCache.set(date, usdPerEurOn(db, date));
    return fxCache.get(date) ?? null;
  };
  const insert = db.prepare(
    `INSERT OR IGNORE INTO price_history (card_key, finish, day, cardmarket_cents, platform_avg_cents)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const writeBatch = db.transaction(
    (batch: Array<[string, number, number, number | null, number | null]>) => {
      for (const [cardId, finish, day, cm, avg] of batch) {
        insert.run(ctx.keyOf(cardId), finish, day, cm, avg);
      }
    },
  );

  let batch: Array<[string, number, number, number | null, number | null]> = [];
  let uuids = 0;
  let rows = 0;
  const days = new Set<string>();

  for await (const { uuid, prices } of streamMtgjsonPrices(filePath)) {
    const cardId = map.get(uuid);
    if (!cardId) continue;
    uuids++;
    const groups = new Map<string, SourcePrice[]>();
    for (const p of flattenCardPrices(prices)) {
      const key = `${p.finish}|${p.date}`;
      const list = groups.get(key) ?? [];
      list.push({
        sourceId: p.sourceId,
        priceType: p.priceType,
        amountCents: p.amountCents,
        currency: p.currency,
      });
      groups.set(key, list);
    }
    for (const [key, list] of groups) {
      const [finish, date] = key.split('|') as [Finish, string];
      const d1 = computeD1(list, fxFor(date), ctx.weights);
      if (!shouldKeepHistory(ctx, cardId, d1.cardmarketCents, d1.platformAvgCents)) continue;
      batch.push([
        cardId,
        FINISH_CODE[finish],
        dayNumber(date),
        d1.cardmarketCents,
        d1.platformAvgCents,
      ]);
      days.add(date);
      rows++;
    }
    if (batch.length >= 5000) {
      writeBatch(batch);
      batch = [];
    }
  }
  writeBatch(batch);
  return { uuids, rows, days: days.size };
}
