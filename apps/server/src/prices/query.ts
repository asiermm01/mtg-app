import type { Db } from '../db/connection.js';
import {
  computeD1,
  dateFromDay,
  FINISH_FROM_CODE,
  type Finish,
  type SourcePrice,
} from './compute.js';
import { usdCentsToEur, usdPerEurOn } from './fx.js';
import { loadWeights } from './store.js';

export interface SourceDetail {
  sourceId: string;
  sourceName: string;
  priceType: string;
  date: string;
  amountCents: number;
  currency: string;
  eurCents: number | null;
}

export interface FinishPrices {
  finish: Finish;
  /** D1: tendencia de Cardmarket (referencia para España). */
  cardmarketCents: number | null;
  /** D1: media orientativa de plataformas en EUR. */
  platformAvgCents: number | null;
  sources: SourceDetail[];
  history: Array<{ date: string; cardmarketCents: number | null; platformAvgCents: number | null }>;
}

export interface CardPrices {
  cardId: string;
  usdPerEur: number | null;
  finishes: FinishPrices[];
}

/** Precios actuales y recientes de una carta, por acabado. */
export function getCardPrices(db: Db, cardId: string, historyDays = 180): CardPrices {
  const latest = db
    .prepare(
      `SELECT l.finish, l.source_id, s.name AS source_name, l.price_type, l.date, l.amount_cents, l.currency
       FROM price_latest l JOIN price_sources s ON s.id = l.source_id
       WHERE l.card_id = ?
       ORDER BY l.finish, s.id, l.price_type`,
    )
    .all(cardId) as Array<{
    finish: Finish;
    source_id: string;
    source_name: string;
    price_type: string;
    date: string;
    amount_cents: number;
    currency: string;
  }>;

  const newest =
    latest
      .map((r) => r.date)
      .sort()
      .at(-1) ?? new Date().toISOString().slice(0, 10);
  const usdPerEur = usdPerEurOn(db, newest);
  const weights = loadWeights(db);

  const history = db
    .prepare(
      `SELECT h.finish, h.day, h.cardmarket_cents, h.platform_avg_cents
       FROM price_history h JOIN card_keys k ON k.key = h.card_key
       WHERE k.card_id = ? AND h.day >= (SELECT max(day) FROM price_history) - ?
       ORDER BY h.day`,
    )
    .all(cardId, historyDays) as Array<{
    finish: number;
    day: number;
    cardmarket_cents: number | null;
    platform_avg_cents: number | null;
  }>;

  const finishes = new Set<Finish>([
    ...latest.map((r) => r.finish),
    ...history.map((h) => FINISH_FROM_CODE[h.finish] as Finish),
  ]);

  const result: FinishPrices[] = [];
  for (const finish of ['nonfoil', 'foil', 'etched'] as Finish[]) {
    if (!finishes.has(finish)) continue;
    const rows = latest.filter((r) => r.finish === finish);
    const prices: SourcePrice[] = rows.map((r) => ({
      sourceId: r.source_id,
      priceType: r.price_type,
      amountCents: r.amount_cents,
      currency: r.currency,
    }));
    const d1 = computeD1(prices, usdPerEur, weights);
    result.push({
      finish,
      cardmarketCents: d1.cardmarketCents,
      platformAvgCents: d1.platformAvgCents,
      sources: rows.map((r) => ({
        sourceId: r.source_id,
        sourceName: r.source_name,
        priceType: r.price_type,
        date: r.date,
        amountCents: r.amount_cents,
        currency: r.currency,
        eurCents:
          r.currency === 'EUR'
            ? r.amount_cents
            : usdPerEur
              ? usdCentsToEur(r.amount_cents, usdPerEur)
              : null,
      })),
      history: history
        .filter((h) => FINISH_FROM_CODE[h.finish] === finish)
        .map((h) => ({
          date: dateFromDay(h.day),
          cardmarketCents: h.cardmarket_cents,
          platformAvgCents: h.platform_avg_cents,
        })),
    });
  }
  return { cardId, usdPerEur, finishes: result };
}

export interface UnpricedReport {
  catalogCards: number;
  pricedCards: number;
  collection: {
    items: number;
    unpriced: Array<{
      collectionItemId: number;
      cardId: string;
      name: string;
      setCode: string;
      collectorNumber: string;
      finish: string;
    }>;
  };
}

/** Informe de cartas sin precio (D5: se excluyen del valor y se listan aparte). */
export function unpricedReport(db: Db): UnpricedReport {
  const counts = db
    .prepare(
      `SELECT (SELECT count(*) FROM cards) AS catalog,
              (SELECT count(DISTINCT card_id) FROM price_latest) AS priced,
              (SELECT count(*) FROM collection_items) AS items`,
    )
    .get() as { catalog: number; priced: number; items: number };
  const unpriced = db
    .prepare(
      `SELECT ci.id AS collectionItemId, c.id AS cardId, c.name, c.set_code AS setCode,
              c.collector_number AS collectorNumber, ci.finish
       FROM collection_items ci JOIN cards c ON c.id = ci.card_id
       WHERE NOT EXISTS (
         SELECT 1 FROM price_latest l WHERE l.card_id = ci.card_id AND l.finish = ci.finish
       )
       ORDER BY c.name`,
    )
    .all() as UnpricedReport['collection']['unpriced'];
  return {
    catalogCards: counts.catalog,
    pricedCards: counts.priced,
    collection: { items: counts.items, unpriced },
  };
}

export function getPriceStatus(db: Db) {
  const state = db
    .prepare('SELECT remote_updated_at, imported_at, detail FROM sync_state WHERE source = ?')
    .get('prices') as
    | { remote_updated_at: string | null; imported_at: string; detail: string }
    | undefined;
  const history = db
    .prepare(
      'SELECT count(*) AS rows, count(DISTINCT day) AS days, min(day) AS first, max(day) AS last FROM price_history',
    )
    .get() as { rows: number; days: number; first: number | null; last: number | null };
  return {
    asOfDate: state?.remote_updated_at ?? null,
    importedAt: state?.imported_at ?? null,
    lastReport: state?.detail ? JSON.parse(state.detail) : null,
    history: {
      rows: history.rows,
      days: history.days,
      from: history.first !== null ? dateFromDay(history.first) : null,
      to: history.last !== null ? dateFromDay(history.last) : null,
    },
  };
}
