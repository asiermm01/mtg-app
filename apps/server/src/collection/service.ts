import type { Db } from '../db/connection.js';

// Colección (R1, APP-06): alta, edición, borrado, filtros y valor con el último precio conocido.
// El valor usa los dos precios de D1. Las cartas sin precio no suman y se cuentan aparte (D5).
// La plusvalía solo se calcula con las cartas que tienen precio de compra en euros.

export const FINISHES = ['nonfoil', 'foil', 'etched'] as const;
export const CONDITIONS = ['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'] as const;
export type CollectionFinish = (typeof FINISHES)[number];
export type Condition = (typeof CONDITIONS)[number];

export interface ValuedItem {
  quantity: number;
  cardmarketCents: number | null;
  platformAvgCents: number | null;
  purchasePriceCents: number | null;
}

export interface CollectionTotals {
  cards: number;
  entries: number;
  valueCardmarketCents: number;
  valueAverageCents: number;
  unpricedCards: number;
  /** Coste de las cartas con precio de compra (por unidad × cantidad). */
  costCents: number;
  /** Valor en Cardmarket de esas mismas cartas menos su coste; null si ninguna tiene precio de compra. */
  gainCardmarketCents: number | null;
  gainAverageCents: number | null;
}

/** Plusvalía de una entrada con un precio de referencia; null si falta el precio o el coste. */
export function itemGain(item: ValuedItem, priceCents: number | null): number | null {
  if (priceCents === null || item.purchasePriceCents === null) return null;
  return (priceCents - item.purchasePriceCents) * item.quantity;
}

export function computeTotals(items: ValuedItem[]): CollectionTotals {
  const t: CollectionTotals = {
    cards: 0,
    entries: items.length,
    valueCardmarketCents: 0,
    valueAverageCents: 0,
    unpricedCards: 0,
    costCents: 0,
    gainCardmarketCents: null,
    gainAverageCents: null,
  };
  for (const item of items) {
    t.cards += item.quantity;
    if (item.cardmarketCents !== null)
      t.valueCardmarketCents += item.cardmarketCents * item.quantity;
    if (item.platformAvgCents !== null)
      t.valueAverageCents += item.platformAvgCents * item.quantity;
    if (item.cardmarketCents === null && item.platformAvgCents === null)
      t.unpricedCards += item.quantity;
    if (item.purchasePriceCents !== null) t.costCents += item.purchasePriceCents * item.quantity;
    const gCm = itemGain(item, item.cardmarketCents);
    if (gCm !== null) t.gainCardmarketCents = (t.gainCardmarketCents ?? 0) + gCm;
    const gAvg = itemGain(item, item.platformAvgCents);
    if (gAvg !== null) t.gainAverageCents = (t.gainAverageCents ?? 0) + gAvg;
  }
  return t;
}

export interface CollectionItem extends ValuedItem {
  id: number;
  cardId: string;
  oracleId: string;
  name: string;
  setCode: string;
  setName: string;
  collectorNumber: string;
  rarity: string;
  colorIdentity: string[];
  imageSmall: string | null;
  finish: CollectionFinish;
  condition: Condition;
  language: string;
  priceDate: string | null;
  gainCardmarketCents: number | null;
  notes: string | null;
  createdAt: string;
}

export interface CollectionFilters {
  q?: string;
  /** Letras WUBRG; «C» para incoloras. La carta debe tener todos los colores pedidos. */
  colors?: string;
  set?: string;
  rarity?: string;
  /** Formato de juego en el que la carta es legal (commander, modern…). */
  format?: string;
  minCents?: number;
  maxCents?: number;
  sort?: 'name' | 'value' | 'gain' | 'set' | 'added';
  dir?: 'asc' | 'desc';
}

interface Row {
  id: number;
  card_id: string;
  oracle_id: string;
  name: string;
  set_code: string;
  set_name: string;
  collector_number: string;
  rarity: string;
  color_identity: string;
  image_uris: string | null;
  quantity: number;
  finish: CollectionFinish;
  condition: Condition;
  language: string;
  purchase_price_cents: number | null;
  purchase_currency: string | null;
  notes: string | null;
  created_at: string;
  day: number | null;
  cardmarket_cents: number | null;
  platform_avg_cents: number | null;
}

function imageSmall(json: string | null): string | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as { front?: Record<string, string> };
    return parsed.front?.small ?? parsed.front?.normal ?? null;
  } catch {
    return null;
  }
}

function dayToDate(day: number | null): string | null {
  return day === null ? null : new Date(day * 86_400_000).toISOString().slice(0, 10);
}

export function listCollection(db: Db, filters: CollectionFilters = {}): CollectionItem[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters.q?.trim()) {
    where.push('c.name LIKE ?');
    params.push(`%${filters.q.trim()}%`);
  }
  if (filters.set) {
    where.push('c.set_code = ?');
    params.push(filters.set.toLowerCase());
  }
  if (filters.rarity) {
    where.push('c.rarity = ?');
    params.push(filters.rarity);
  }
  if (filters.format) {
    where.push("json_extract(c.legalities, '$.' || ?) IN ('legal', 'restricted')");
    params.push(filters.format);
  }
  for (const color of (filters.colors ?? '').toUpperCase()) {
    if (color === 'C') where.push("c.color_identity = '[]'");
    else if ('WUBRG'.includes(color)) {
      where.push('c.color_identity LIKE ?');
      params.push(`%"${color}"%`);
    }
  }

  const rows = db
    .prepare(
      `SELECT ci.id, ci.card_id, c.oracle_id, c.name, c.set_code, c.set_name, c.collector_number,
              c.rarity, c.color_identity, c.image_uris, ci.quantity, ci.finish, ci.condition,
              ci.language, ci.purchase_price_cents, ci.purchase_currency, ci.notes, ci.created_at,
              ph.day, ph.cardmarket_cents, ph.platform_avg_cents
       FROM collection_items ci
       JOIN cards c ON c.id = ci.card_id
       LEFT JOIN card_keys k ON k.card_id = ci.card_id
       LEFT JOIN price_history ph ON ph.card_key = k.key
         AND ph.finish = CASE ci.finish WHEN 'nonfoil' THEN 0 WHEN 'foil' THEN 1 ELSE 2 END
         AND ph.day = (SELECT MAX(p2.day) FROM price_history p2
                       WHERE p2.card_key = ph.card_key AND p2.finish = ph.finish)
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`,
    )
    .all(...params) as Row[];

  let items: CollectionItem[] = rows.map((r) => {
    const purchase =
      r.purchase_currency && r.purchase_currency !== 'EUR' ? null : r.purchase_price_cents;
    const item: CollectionItem = {
      id: r.id,
      cardId: r.card_id,
      oracleId: r.oracle_id,
      name: r.name,
      setCode: r.set_code,
      setName: r.set_name,
      collectorNumber: r.collector_number,
      rarity: r.rarity,
      colorIdentity: JSON.parse(r.color_identity) as string[],
      imageSmall: imageSmall(r.image_uris),
      quantity: r.quantity,
      finish: r.finish,
      condition: r.condition,
      language: r.language,
      purchasePriceCents: purchase,
      cardmarketCents: r.cardmarket_cents,
      platformAvgCents: r.platform_avg_cents,
      priceDate: dayToDate(r.day),
      gainCardmarketCents: null,
      notes: r.notes,
      createdAt: r.created_at,
    };
    item.gainCardmarketCents = itemGain(item, item.cardmarketCents);
    return item;
  });

  const unit = (i: CollectionItem) => i.cardmarketCents ?? i.platformAvgCents;
  if (filters.minCents !== undefined || filters.maxCents !== undefined) {
    items = items.filter((i) => {
      const p = unit(i);
      if (p === null) return false;
      return p >= (filters.minCents ?? 0) && p <= (filters.maxCents ?? Number.POSITIVE_INFINITY);
    });
  }

  const sort = filters.sort ?? 'name';
  const sign =
    (filters.dir ?? (sort === 'value' || sort === 'gain' || sort === 'added' ? 'desc' : 'asc')) ===
    'asc'
      ? 1
      : -1;
  const key = (i: CollectionItem): number | string => {
    if (sort === 'value') return (unit(i) ?? -1) * i.quantity;
    if (sort === 'gain') return i.gainCardmarketCents ?? Number.NEGATIVE_INFINITY;
    if (sort === 'set') return `${i.setCode} ${i.collectorNumber.padStart(5, '0')}`;
    if (sort === 'added') return i.createdAt;
    return i.name.toLowerCase();
  };
  items.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka < kb) return -sign;
    if (ka > kb) return sign;
    return a.name.localeCompare(b.name);
  });
  return items;
}

export interface ItemInput {
  cardId: string;
  quantity: number;
  finish: CollectionFinish;
  condition?: Condition;
  language?: string;
  purchasePriceCents?: number | null;
  notes?: string | null;
}

export class CollectionError extends Error {}

function validate(db: Db, input: Partial<ItemInput>, cardId: string): void {
  if (input.quantity !== undefined && (!Number.isInteger(input.quantity) || input.quantity < 1)) {
    throw new CollectionError('La cantidad debe ser un número entero mayor que 0.');
  }
  if (input.finish !== undefined) {
    if (!FINISHES.includes(input.finish)) throw new CollectionError('Acabado no válido.');
    const row = db.prepare('SELECT finishes FROM cards WHERE id = ?').get(cardId) as
      | { finishes: string }
      | undefined;
    const allowed = row ? (JSON.parse(row.finishes) as string[]) : [];
    if (allowed.length > 0 && !allowed.includes(input.finish)) {
      throw new CollectionError(`Esta edición no existe en acabado ${input.finish}.`);
    }
  }
  if (input.condition !== undefined && !CONDITIONS.includes(input.condition)) {
    throw new CollectionError('Estado no válido.');
  }
  if (
    input.purchasePriceCents !== undefined &&
    input.purchasePriceCents !== null &&
    (!Number.isInteger(input.purchasePriceCents) || input.purchasePriceCents < 0)
  ) {
    throw new CollectionError('El precio de compra debe ser una cantidad en céntimos, 0 o más.');
  }
}

export function addItem(db: Db, input: ItemInput): number {
  const card = db.prepare('SELECT id FROM cards WHERE id = ?').get(input.cardId);
  if (!card) throw new CollectionError('Carta no encontrada en el catálogo.');
  validate(db, input, input.cardId);
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO collection_items (card_id, quantity, finish, condition, language,
         purchase_price_cents, purchase_currency, source, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)`,
    )
    .run(
      input.cardId,
      input.quantity,
      input.finish,
      input.condition ?? 'NM',
      input.language ?? 'en',
      input.purchasePriceCents ?? null,
      input.purchasePriceCents == null ? null : 'EUR',
      input.notes ?? null,
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

export function updateItem(db: Db, id: number, input: Partial<Omit<ItemInput, 'cardId'>>): boolean {
  const current = db.prepare('SELECT card_id FROM collection_items WHERE id = ?').get(id) as
    | { card_id: string }
    | undefined;
  if (!current) return false;
  validate(db, input, current.card_id);
  const sets: string[] = [];
  const params: unknown[] = [];
  const map: Record<string, string> = {
    quantity: 'quantity',
    finish: 'finish',
    condition: 'condition',
    language: 'language',
    purchasePriceCents: 'purchase_price_cents',
    notes: 'notes',
  };
  for (const [k, col] of Object.entries(map)) {
    const v = (input as Record<string, unknown>)[k];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      params.push(v);
    }
  }
  if (input.purchasePriceCents !== undefined) {
    sets.push('purchase_currency = ?');
    params.push(input.purchasePriceCents === null ? null : 'EUR');
  }
  if (sets.length === 0) return true;
  sets.push('updated_at = ?');
  params.push(new Date().toISOString(), id);
  db.prepare(`UPDATE collection_items SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return true;
}

export function deleteItem(db: Db, id: number): boolean {
  return db.prepare('DELETE FROM collection_items WHERE id = ?').run(id).changes > 0;
}
