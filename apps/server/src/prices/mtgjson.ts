import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import chain from 'stream-chain';
import { parser } from 'stream-json';
import { pick } from 'stream-json/filters/pick.js';
import { streamObject } from 'stream-json/streamers/stream-object.js';
import type { Db } from '../db/connection.js';
import { type Finish, priceToCents } from './compute.js';

// MTGJSON (licencia MIT): https://mtgjson.com
export const MTGJSON_TODAY_URL = 'https://mtgjson.com/api/v5/AllPricesToday.json.gz';
export const MTGJSON_ALL_URL = 'https://mtgjson.com/api/v5/AllPrices.json.gz';
export const MTGJSON_IDENTIFIERS_URL = 'https://mtgjson.com/api/v5/csv/cardIdentifiers.csv.gz';

/** Proveedores de MTGJSON que se guardan, con su fuente en price_sources. */
export const MTGJSON_PROVIDERS: Record<string, string> = {
  cardmarket: 'mtgjson_cardmarket',
  tcgplayer: 'mtgjson_tcgplayer',
  cardkingdom: 'mtgjson_cardkingdom',
  cardsphere: 'mtgjson_cardsphere',
  manapool: 'mtgjson_manapool',
};

const FINISHES: Record<string, Finish> = { normal: 'nonfoil', foil: 'foil', etched: 'etched' };

export interface PricePoint {
  sourceId: string;
  priceType: 'retail' | 'buylist';
  finish: Finish;
  date: string;
  amountCents: number;
  currency: string;
}

type PricePoints = Partial<Record<'normal' | 'foil' | 'etched', Record<string, number>>>;
type PriceList = { currency?: string; retail?: PricePoints; buylist?: PricePoints };
export type CardPrices = { paper?: Record<string, PriceList> };

/** Aplana los precios en papel de una carta de MTGJSON. Ignora MTGO y proveedores desconocidos. */
export function flattenCardPrices(prices: CardPrices): PricePoint[] {
  const points: PricePoint[] = [];
  for (const [provider, list] of Object.entries(prices.paper ?? {})) {
    const sourceId = MTGJSON_PROVIDERS[provider];
    if (!sourceId || !list) continue;
    const currency = list.currency ?? 'USD';
    for (const priceType of ['retail', 'buylist'] as const) {
      for (const [finishKey, series] of Object.entries(list[priceType] ?? {})) {
        const finish = FINISHES[finishKey];
        if (!finish || !series) continue;
        for (const [date, value] of Object.entries(series)) {
          const amountCents = priceToCents(value);
          if (amountCents !== null) {
            points.push({ sourceId, priceType, finish, date, amountCents, currency });
          }
        }
      }
    }
  }
  return points;
}

/** Recorre en streaming un archivo AllPrices o AllPricesToday (.json.gz). */
export async function* streamMtgjsonPrices(
  filePath: string,
): AsyncGenerator<{ uuid: string; prices: CardPrices }> {
  const pipeline = chain([
    createReadStream(filePath),
    createGunzip(),
    parser(),
    pick({ filter: 'data' }),
    streamObject(),
  ]);
  for await (const item of pipeline as AsyncIterable<{ key: string; value: CardPrices }>) {
    yield { uuid: item.key, prices: item.value };
  }
}

/** Separa una línea CSV respetando comillas (RFC 4180). */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

/**
 * Importa la correspondencia uuid de MTGJSON → id de Scryfall desde cardIdentifiers.csv.gz.
 * Solo guarda cartas que existen en el catálogo local.
 */
export async function importMtgjsonIdentifiers(
  db: Db,
  filePath: string,
): Promise<{ rows: number; mapped: number }> {
  const lines = createInterface({
    input: createReadStream(filePath).pipe(createGunzip()),
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  const exists = db.prepare('SELECT 1 FROM cards WHERE id = ?');
  const insert = db.prepare(
    'INSERT INTO mtgjson_map (uuid, card_id) VALUES (?, ?) ON CONFLICT(uuid) DO UPDATE SET card_id = excluded.card_id',
  );
  const setUuid = db.prepare(
    'UPDATE cards SET mtgjson_uuid = ? WHERE id = ? AND (mtgjson_uuid IS NULL OR mtgjson_uuid = ?)',
  );
  const writeBatch = db.transaction((pairs: Array<[string, string]>) => {
    for (const [uuid, cardId] of pairs) {
      insert.run(uuid, cardId);
      setUuid.run(uuid, cardId, uuid);
    }
  });

  let uuidIndex = -1;
  let scryfallIndex = -1;
  let rows = 0;
  let mapped = 0;
  let batch: Array<[string, string]> = [];
  for await (const line of lines) {
    if (uuidIndex < 0) {
      const header = parseCsvLine(line);
      uuidIndex = header.indexOf('uuid');
      scryfallIndex = header.indexOf('scryfallId');
      if (uuidIndex < 0 || scryfallIndex < 0) {
        throw new Error('cardIdentifiers.csv no tiene las columnas uuid y scryfallId');
      }
      continue;
    }
    if (!line) continue;
    rows++;
    const fields = parseCsvLine(line);
    const uuid = fields[uuidIndex];
    const scryfallId = fields[scryfallIndex];
    if (!uuid || !scryfallId || !exists.get(scryfallId)) continue;
    batch.push([uuid, scryfallId]);
    mapped++;
    if (batch.length >= 5000) {
      writeBatch(batch);
      batch = [];
    }
  }
  if (batch.length > 0) writeBatch(batch);
  return { rows, mapped };
}
