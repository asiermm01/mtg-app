// Cálculo de los dos precios de la decisión D1 para una carta, acabado y día.
//   cardmarket: tendencia de la guía de Cardmarket; si no hay, el precio de Cardmarket de MTGJSON.
//   platformAvg: media ponderada en EUR de los precios de venta de cada plataforma.
// Los precios de recompra (buylist) no entran en la media.

export type Finish = 'nonfoil' | 'foil' | 'etched';

export const FINISH_CODE: Record<Finish, number> = { nonfoil: 0, foil: 1, etched: 2 };
export const FINISH_FROM_CODE: Finish[] = ['nonfoil', 'foil', 'etched'];

export interface SourcePrice {
  sourceId: string;
  priceType: string;
  amountCents: number;
  currency: string;
}

export interface D1Prices {
  cardmarketCents: number | null;
  platformAvgCents: number | null;
  /** Precios usados en la media, ya en EUR. */
  used: Array<{ sourceId: string; eurCents: number; weight: number }>;
}

/** Proveedores que entran en la media y fuente de cada uno. Cardmarket cuenta una sola vez. */
const AVERAGE_SOURCES = [
  'mtgjson_tcgplayer',
  'mtgjson_cardkingdom',
  'mtgjson_cardsphere',
  'mtgjson_manapool',
];

function find(prices: SourcePrice[], sourceId: string, priceType: string): SourcePrice | undefined {
  return prices.find((p) => p.sourceId === sourceId && p.priceType === priceType);
}

function toEur(price: SourcePrice, usdPerEur: number | null): number | null {
  if (price.currency === 'EUR') return price.amountCents;
  if (price.currency === 'USD' && usdPerEur) return Math.round(price.amountCents / usdPerEur);
  return null;
}

export function computeD1(
  prices: SourcePrice[],
  usdPerEur: number | null,
  weights: Record<string, number>,
): D1Prices {
  const guide = find(prices, 'cardmarket_guide', 'trend');
  const fallback = find(prices, 'mtgjson_cardmarket', 'retail');
  const reference = guide ?? fallback;
  const cardmarketCents = reference ? reference.amountCents : null;

  const used: D1Prices['used'] = [];
  if (cardmarketCents !== null) {
    used.push({
      sourceId: reference?.sourceId ?? 'cardmarket_guide',
      eurCents: cardmarketCents,
      weight: weights.cardmarket_guide ?? 1,
    });
  }
  for (const sourceId of AVERAGE_SOURCES) {
    const retail = find(prices, sourceId, 'retail');
    const weight = weights[sourceId] ?? 1;
    if (!retail || weight <= 0) continue;
    const eur = toEur(retail, usdPerEur);
    if (eur !== null) used.push({ sourceId, eurCents: eur, weight });
  }

  const totalWeight = used.reduce((sum, u) => sum + u.weight, 0);
  const platformAvgCents =
    totalWeight > 0
      ? Math.round(used.reduce((sum, u) => sum + u.eurCents * u.weight, 0) / totalWeight)
      : null;

  return { cardmarketCents, platformAvgCents, used };
}

/** Días desde 1970-01-01 para una fecha ISO (YYYY-MM-DD). */
export function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 86_400_000);
}

export function dateFromDay(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

/** Convierte un precio decimal de una fuente a céntimos, o null si no es válido. */
export function priceToCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
}
