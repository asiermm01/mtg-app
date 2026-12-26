import type { Db } from '../db/connection.js';
import { usdCentsToEur, usdPerEurOn } from '../prices/fx.js';

// Aviso «posible precio anómalo» (APP-25). Una venta suelta muy cara dispara la tendencia de Cardmarket
// aunque la carta siga disponible al precio de siempre. Se detecta solo con precios guardados, sin IA.

export interface MarketSnapshot {
  trendCents: number;
  lowCents: number | null;
  avg1Cents: number | null;
  avg7Cents: number | null;
  avg30Cents: number | null;
  /** Mediana de las tiendas de EE. UU. en céntimos de euro (null si no hay datos o tipo de cambio). */
  usCents: number | null;
}

export interface Anomaly {
  reasons: string[];
  lowCents: number;
}

/** La tendencia debe duplicar al menos la copia más barata. */
const LOW_GAP = 2;
/** EE. UU. respalda la subida si la tendencia no llega a esta proporción de su precio. */
const US_GAP = 1.5;
/** Media del último día que delata una venta suelta. */
const DAY_GAP = 2;
/** Sin venta suelta visible, diferencia con EE. UU. que basta por sí sola. */
const US_STRONG_GAP = 3;

const eur = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;

/** Decide si una subida parece un precio distorsionado. Es prudente: ante datos incompletos no avisa. */
export function detectAnomaly(s: MarketSnapshot): Anomaly | null {
  const { trendCents: trend, lowCents: low, avg1Cents: avg1, usCents: us } = s;
  if (low === null || low <= 0 || trend < low * LOW_GAP) return null;
  if (us !== null && trend < us * US_GAP) return null;
  const singleSale = avg1 !== null && avg1 >= trend * DAY_GAP;
  const farFromUs = us !== null && trend >= us * US_STRONG_GAP;
  if (!singleSale && !farFromUs) return null;

  const reasons = [`La tendencia es ${eur(trend)}, pero hay copias desde ${eur(low)}.`];
  if (singleSale)
    reasons.push(
      `La media de ventas del último día es ${eur(avg1)}: puede deberse a una sola venta muy cara.`,
    );
  if (us !== null) reasons.push(`En tiendas de EE. UU. cuesta unos ${eur(us)}.`);
  return { reasons, lowCents: low };
}

const US_SOURCES = [
  'mtgjson_tcgplayer',
  'mtgjson_cardkingdom',
  'mtgjson_cardsphere',
  'mtgjson_manapool',
];

/** Lector de los precios del último día de una carta. Null si no hay tendencia de la guía de Cardmarket. */
export function marketSnapshotReader(
  db: Db,
): (cardId: string, finish: string) => MarketSnapshot | null {
  const prices = db.prepare(
    `SELECT source_id, price_type, date, amount_cents, currency FROM price_latest
     WHERE card_id = ? AND finish = ?`,
  );
  const fx = new Map<string, number | null>();
  const rateOn = (date: string) => {
    if (!fx.has(date)) fx.set(date, usdPerEurOn(db, date));
    return fx.get(date) ?? null;
  };
  return (cardId, finish) => {
    const rows = prices.all(cardId, finish) as Array<{
      source_id: string;
      price_type: string;
      date: string;
      amount_cents: number;
      currency: string;
    }>;
    const guide = new Map(
      rows
        .filter((r) => r.source_id === 'cardmarket_guide')
        .map((r) => [r.price_type, r.amount_cents]),
    );
    const trendCents = guide.get('trend');
    if (trendCents === undefined) return null;
    const us = rows
      .filter(
        (r) =>
          US_SOURCES.includes(r.source_id) && r.price_type === 'retail' && r.currency === 'USD',
      )
      .map((r) => {
        const rate = rateOn(r.date);
        return rate === null ? null : usdCentsToEur(r.amount_cents, rate);
      })
      .filter((c): c is number => c !== null)
      .sort((a, b) => a - b);
    const mid = Math.floor(us.length / 2);
    const median =
      us.length === 0
        ? null
        : us.length % 2
          ? (us[mid] as number)
          : Math.round(((us[mid - 1] as number) + (us[mid] as number)) / 2);
    return {
      trendCents,
      lowCents: guide.get('low') ?? null,
      avg1Cents: guide.get('avg1') ?? null,
      avg7Cents: guide.get('avg7') ?? null,
      avg30Cents: guide.get('avg30') ?? null,
      usCents: median,
    };
  };
}

/** Añade el aviso a las subidas cuyo precio mostrado es la tendencia de la guía de Cardmarket. */
export function withAnomalies<
  T extends { cardId: string; finish: string; basis: string; toCents: number; changeCents: number },
>(db: Db, movers: T[]): Array<T & { anomaly: Anomaly | null }> {
  const snapshotOf = marketSnapshotReader(db);
  return movers.map((m) => {
    const s = m.basis === 'cardmarket' && m.changeCents > 0 ? snapshotOf(m.cardId, m.finish) : null;
    return { ...m, anomaly: s && s.trendCents === m.toCents ? detectAnomaly(s) : null };
  });
}
