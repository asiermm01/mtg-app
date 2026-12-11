import type { Db } from '../db/connection.js';
import { dateFromDay, FINISH_CODE } from './compute.js';

export interface CurrentPrice {
  cardmarketCents: number | null;
  platformAvgCents: number | null;
  date: string | null;
}

/** Último precio guardado (D1) de una carta y acabado. */
export function currentPriceGetter(
  db: Db,
): (cardId: string, finish: 'nonfoil' | 'foil' | 'etched') => CurrentPrice {
  const stmt = db.prepare(
    `SELECT ph.day, ph.cardmarket_cents, ph.platform_avg_cents FROM card_keys k
     JOIN price_history ph ON ph.card_key = k.key AND ph.finish = ?
     WHERE k.card_id = ? ORDER BY ph.day DESC LIMIT 1`,
  );
  return (cardId, finish) => {
    const r = stmt.get(FINISH_CODE[finish], cardId) as
      | { day: number; cardmarket_cents: number | null; platform_avg_cents: number | null }
      | undefined;
    return {
      cardmarketCents: r?.cardmarket_cents ?? null,
      platformAvgCents: r?.platform_avg_cents ?? null,
      date: r ? dateFromDay(r.day) : null,
    };
  };
}

/** Precio de referencia: Cardmarket y, si falta, la media de plataformas. */
export function refPrice(
  p: Pick<CurrentPrice, 'cardmarketCents' | 'platformAvgCents'>,
): number | null {
  return p.cardmarketCents ?? p.platformAvgCents;
}
