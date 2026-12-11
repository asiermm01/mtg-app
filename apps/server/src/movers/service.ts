import type { Db } from '../db/connection.js';
import { dateFromDay, FINISH_FROM_CODE } from '../prices/compute.js';

// Mayores variaciones (R4, APP-09): subidas y bajadas porcentuales en 7, 30 y 180 días,
// calculadas solo con el historial guardado (price_history). No descarga nada.

export const WINDOWS = [7, 30, 180] as const;
export type WindowDays = (typeof WINDOWS)[number];

export interface PricePair {
  cardmarketCents: number | null;
  platformAvgCents: number | null;
}

export interface Change {
  basis: 'cardmarket' | 'average';
  fromCents: number;
  toCents: number;
  changeCents: number;
  changeBasisPoints: number;
}

/**
 * Variación entre dos días. Usa el mismo tipo de precio en ambos: Cardmarket si los dos lo tienen;
 * si no, la media de plataformas. Null si no hay un par comparable o el precio de partida es 0.
 */
export function computeChange(then: PricePair, now: PricePair): Change | null {
  let basis: Change['basis'];
  let from: number | null;
  let to: number | null;
  if (then.cardmarketCents !== null && now.cardmarketCents !== null) {
    basis = 'cardmarket';
    from = then.cardmarketCents;
    to = now.cardmarketCents;
  } else {
    basis = 'average';
    from = then.platformAvgCents;
    to = now.platformAvgCents;
  }
  if (from === null || to === null || from <= 0) return null;
  return {
    basis,
    fromCents: from,
    toCents: to,
    changeCents: to - from,
    changeBasisPoints: Math.round(((to - from) / from) * 10_000),
  };
}

export interface MoverFilters {
  windowDays: WindowDays;
  scope: 'collection' | 'market';
  /** Precio actual mínimo, para quitar el ruido de cartas baratas. */
  minCents: number;
  limit: number;
}

export interface Mover extends Change {
  cardId: string;
  finish: 'nonfoil' | 'foil' | 'etched';
  name: string;
  setCode: string;
  setName: string;
  collectorNumber: string;
  rarity: string;
  fromDate: string;
  toDate: string;
  inCollection: number;
}

export interface MoversResult {
  windowDays: number;
  latestDate: string | null;
  /** Día más antiguo del historial: si está después del inicio de la ventana, no hay datos suficientes. */
  oldestDate: string | null;
  enoughHistory: boolean;
  up: Mover[];
  down: Mover[];
}

interface Row {
  card_key: number;
  finish: number;
  now_cm: number | null;
  now_avg: number | null;
  then_day: number;
  then_cm: number | null;
  then_avg: number | null;
  card_id: string;
  name: string;
  set_code: string;
  set_name: string;
  collector_number: string;
  rarity: string;
  in_collection: number;
}

export function findMovers(db: Db, filters: MoverFilters): MoversResult {
  const bounds = db
    .prepare('SELECT MAX(day) AS latest, MIN(day) AS oldest FROM price_history')
    .get() as {
    latest: number | null;
    oldest: number | null;
  };
  const empty: MoversResult = {
    windowDays: filters.windowDays,
    latestDate: bounds.latest === null ? null : dateFromDay(bounds.latest),
    oldestDate: bounds.oldest === null ? null : dateFromDay(bounds.oldest),
    enoughHistory: false,
    up: [],
    down: [],
  };
  if (bounds.latest === null || bounds.oldest === null) return empty;
  const cutoff = bounds.latest - filters.windowDays;
  if (bounds.oldest > cutoff) return empty;

  const collectionOnly =
    filters.scope === 'collection'
      ? `AND EXISTS (SELECT 1 FROM collection_items ci WHERE ci.card_id = k.card_id
           AND ci.finish = CASE now.finish WHEN 0 THEN 'nonfoil' WHEN 1 THEN 'foil' ELSE 'etched' END)`
      : '';
  const rows = db
    .prepare(
      `SELECT now.card_key, now.finish, now.cardmarket_cents AS now_cm, now.platform_avg_cents AS now_avg,
              th.day AS then_day, th.cardmarket_cents AS then_cm, th.platform_avg_cents AS then_avg,
              c.id AS card_id, c.name, c.set_code, c.set_name, c.collector_number, c.rarity,
              (SELECT COALESCE(SUM(ci.quantity), 0) FROM collection_items ci WHERE ci.card_id = c.id
                 AND ci.finish = CASE now.finish WHEN 0 THEN 'nonfoil' WHEN 1 THEN 'foil' ELSE 'etched' END)
                AS in_collection
       FROM price_history now
       JOIN card_keys k ON k.key = now.card_key
       JOIN cards c ON c.id = k.card_id
       JOIN price_history th ON th.card_key = now.card_key AND th.finish = now.finish
         AND th.day = (SELECT MAX(p2.day) FROM price_history p2
                       WHERE p2.card_key = now.card_key AND p2.finish = now.finish AND p2.day <= ?)
       WHERE now.day = ?
         AND COALESCE(now.cardmarket_cents, now.platform_avg_cents) >= ?
         ${collectionOnly}`,
    )
    .all(cutoff, bounds.latest, filters.minCents) as Row[];

  const movers: Mover[] = [];
  for (const r of rows) {
    const change = computeChange(
      { cardmarketCents: r.then_cm, platformAvgCents: r.then_avg },
      { cardmarketCents: r.now_cm, platformAvgCents: r.now_avg },
    );
    if (!change || change.changeCents === 0) continue;
    movers.push({
      ...change,
      cardId: r.card_id,
      finish: FINISH_FROM_CODE[r.finish] ?? 'nonfoil',
      name: r.name,
      setCode: r.set_code,
      setName: r.set_name,
      collectorNumber: r.collector_number,
      rarity: r.rarity,
      fromDate: dateFromDay(r.then_day),
      toDate: dateFromDay(bounds.latest),
      inCollection: r.in_collection,
    });
  }
  const up = movers
    .filter((m) => m.changeBasisPoints > 0)
    .sort((a, b) => b.changeBasisPoints - a.changeBasisPoints || b.changeCents - a.changeCents)
    .slice(0, filters.limit);
  const down = movers
    .filter((m) => m.changeBasisPoints < 0)
    .sort((a, b) => a.changeBasisPoints - b.changeBasisPoints || a.changeCents - b.changeCents)
    .slice(0, filters.limit);
  return { ...empty, enoughHistory: true, up, down };
}
