import { readFileSync } from 'node:fs';
import { type Finish, priceToCents } from './compute.js';

// Guía de precios diaria que Cardmarket publica para sus usuarios (Magic = juego 1).
// Se descarga una vez al día; no se hace scraping de la web.
export const CARDMARKET_GUIDE_URL =
  'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_1.json';

interface GuideEntry {
  idProduct: number;
  [field: string]: number | null | undefined;
}

interface GuideFile {
  version?: number;
  createdAt?: string;
  priceGuides?: GuideEntry[];
}

export interface GuidePrice {
  idProduct: number;
  finish: Finish;
  priceType: string;
  amountCents: number;
}

const METRICS = ['trend', 'avg', 'low', 'avg1', 'avg7', 'avg30'];

/** Lee la guía y devuelve su fecha y los precios por producto, acabado y métrica. */
export function parseCardmarketGuide(filePath: string): { date: string; prices: GuidePrice[] } {
  const file = JSON.parse(readFileSync(filePath, 'utf8')) as GuideFile;
  if (!Array.isArray(file.priceGuides)) {
    throw new Error('La guía de precios de Cardmarket no tiene el formato esperado (priceGuides)');
  }
  const date = (file.createdAt ?? new Date().toISOString()).slice(0, 10);
  const prices: GuidePrice[] = [];
  for (const entry of file.priceGuides) {
    if (typeof entry.idProduct !== 'number') continue;
    for (const metric of METRICS) {
      const normal = priceToCents(entry[metric]);
      if (normal !== null) {
        prices.push({
          idProduct: entry.idProduct,
          finish: 'nonfoil',
          priceType: metric,
          amountCents: normal,
        });
      }
      const foil = priceToCents(entry[`${metric}-foil`]);
      if (foil !== null) {
        prices.push({
          idProduct: entry.idProduct,
          finish: 'foil',
          priceType: metric,
          amountCents: foil,
        });
      }
    }
  }
  return { date, prices };
}
