import type { Db } from '../db/connection.js';
import { currentPriceGetter } from '../prices/current.js';
import { usdCentsToEur, usdPerEurOn } from '../prices/fx.js';

// Comparador de plataformas (F3, APP-16). Las tarifas viven en la tabla `platforms` (editable);
// aquí solo está la fórmula del ingreso neto.

export const STALE_DAYS = 90;

export interface Platform {
  id: string;
  name: string;
  currency: string;
  commissionBp: number;
  commissionCapCents: number | null;
  fixedFeeCents: number;
  paymentFeeBp: number;
  paymentFixedCents: number;
  shippingCents: number;
  taxBp: number;
  usableFromSpain: boolean;
  priceSource: string | null;
  priceType: string;
  priceFactorBp: number;
  notes: string | null;
  sourceUrl: string | null;
  verifiedAt: string | null;
  stale: boolean;
}

export interface NetBreakdown {
  grossCents: number;
  commissionCents: number;
  fixedFeeCents: number;
  paymentFeeCents: number;
  shippingCents: number;
  taxCents: number;
  netCents: number;
}

/**
 * Ingreso neto de un pedido. `units` son los precios unitarios en euros de cada carta del pedido
 * (repetidos según la cantidad). Comisión por artículo con tope; tarifas fijas, de cobro y envío por pedido;
 * impuestos sobre lo que queda.
 */
export function netIncome(
  p: Pick<
    Platform,
    | 'commissionBp'
    | 'commissionCapCents'
    | 'fixedFeeCents'
    | 'paymentFeeBp'
    | 'paymentFixedCents'
    | 'shippingCents'
    | 'taxBp'
  >,
  units: number[],
): NetBreakdown {
  const gross = units.reduce((s, u) => s + u, 0);
  const commission = units.reduce((s, u) => {
    const c = Math.round((u * p.commissionBp) / 10_000);
    return s + (p.commissionCapCents !== null ? Math.min(c, p.commissionCapCents) : c);
  }, 0);
  const payment = units.length
    ? Math.round((gross * p.paymentFeeBp) / 10_000) + p.paymentFixedCents
    : 0;
  const fixed = units.length ? p.fixedFeeCents : 0;
  const shipping = units.length ? p.shippingCents : 0;
  const beforeTax = gross - commission - payment - fixed - shipping;
  const tax = beforeTax > 0 ? Math.round((beforeTax * p.taxBp) / 10_000) : 0;
  return {
    grossCents: gross,
    commissionCents: commission,
    fixedFeeCents: fixed,
    paymentFeeCents: payment,
    shippingCents: shipping,
    taxCents: tax,
    netCents: beforeTax - tax,
  };
}

interface Row {
  id: string;
  name: string;
  currency: string;
  commission_bp: number;
  commission_cap_cents: number | null;
  fixed_fee_cents: number;
  payment_fee_bp: number;
  payment_fixed_cents: number;
  shipping_cents: number;
  tax_bp: number;
  usable_from_spain: number;
  price_source: string | null;
  price_type: string;
  price_factor_bp: number;
  notes: string | null;
  source_url: string | null;
  verified_at: string | null;
}

export function listPlatforms(db: Db, now = new Date()): Platform[] {
  return (
    db.prepare('SELECT * FROM platforms ORDER BY usable_from_spain DESC, name').all() as Row[]
  ).map((r) => ({
    id: r.id,
    name: r.name,
    currency: r.currency,
    commissionBp: r.commission_bp,
    commissionCapCents: r.commission_cap_cents,
    fixedFeeCents: r.fixed_fee_cents,
    paymentFeeBp: r.payment_fee_bp,
    paymentFixedCents: r.payment_fixed_cents,
    shippingCents: r.shipping_cents,
    taxBp: r.tax_bp,
    usableFromSpain: r.usable_from_spain === 1,
    priceSource: r.price_source,
    priceType: r.price_type,
    priceFactorBp: r.price_factor_bp,
    notes: r.notes,
    sourceUrl: r.source_url,
    verifiedAt: r.verified_at,
    stale:
      !r.verified_at ||
      now.getTime() - new Date(`${r.verified_at}T00:00:00Z`).getTime() > STALE_DAYS * 86_400_000,
  }));
}

export class PlatformError extends Error {}

const EDITABLE: Record<string, string> = {
  commissionBp: 'commission_bp',
  commissionCapCents: 'commission_cap_cents',
  fixedFeeCents: 'fixed_fee_cents',
  paymentFeeBp: 'payment_fee_bp',
  paymentFixedCents: 'payment_fixed_cents',
  shippingCents: 'shipping_cents',
  taxBp: 'tax_bp',
  priceFactorBp: 'price_factor_bp',
  usableFromSpain: 'usable_from_spain',
  notes: 'notes',
  sourceUrl: 'source_url',
  verifiedAt: 'verified_at',
};

export function updatePlatform(db: Db, id: string, patch: Record<string, unknown>): boolean {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [k, col] of Object.entries(EDITABLE)) {
    if (!(k in patch)) continue;
    let v = patch[k];
    if (k === 'usableFromSpain') v = v ? 1 : 0;
    else if (k === 'notes' || k === 'sourceUrl') v = v === null ? null : String(v);
    else if (k === 'verifiedAt') {
      if (v !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(v)))
        throw new PlatformError('La fecha debe ser AAAA-MM-DD.');
    } else if (k === 'commissionCapCents' && v === null) {
      // sin tope
    } else if (!Number.isInteger(v) || (v as number) < 0) {
      throw new PlatformError(`Valor no válido para ${k}.`);
    }
    sets.push(`${col} = ?`);
    params.push(v);
  }
  if (!sets.length) return Boolean(db.prepare('SELECT 1 FROM platforms WHERE id = ?').get(id));
  return (
    db.prepare(`UPDATE platforms SET ${sets.join(', ')} WHERE id = ?`).run(...params, id).changes >
    0
  );
}

/** Precio unitario esperado (en céntimos de euro) de una carta en una plataforma, o null si no hay dato. */
export function expectedPriceGetter(
  db: Db,
): (p: Platform, cardId: string, finish: 'nonfoil' | 'foil' | 'etched') => number | null {
  const current = currentPriceGetter(db);
  const latest = db.prepare(
    'SELECT amount_cents, currency, date FROM price_latest WHERE card_id = ? AND finish = ? AND source_id = ? AND price_type = ?',
  );
  return (p, cardId, finish) => {
    let base: number | null = null;
    if (p.priceSource === 'cardmarket_guide') {
      // Tendencia de Cardmarket con su respaldo de MTGJSON (D1).
      base = current(cardId, finish).cardmarketCents;
    } else if (p.priceSource) {
      const r = latest.get(cardId, finish, p.priceSource, p.priceType) as
        | { amount_cents: number; currency: string; date: string }
        | undefined;
      if (r) {
        if (r.currency === 'EUR') base = r.amount_cents;
        else {
          const rate = usdPerEurOn(db, r.date);
          base = rate ? usdCentsToEur(r.amount_cents, rate) : null;
        }
      }
    }
    return base === null ? null : Math.round((base * p.priceFactorBp) / 10_000);
  };
}

// ---------------------------------------------------------------------------
// Listas
// ---------------------------------------------------------------------------

export function createList(db: Db, name: string): number {
  if (!name.trim()) throw new PlatformError('Ponle un nombre a la lista.');
  return Number(
    db
      .prepare('INSERT INTO trade_lists (name, created_at) VALUES (?, ?)')
      .run(name.trim(), new Date().toISOString()).lastInsertRowid,
  );
}

export function deleteList(db: Db, id: number): boolean {
  return db.transaction(() => {
    db.prepare('DELETE FROM trade_list_items WHERE list_id = ?').run(id);
    return db.prepare('DELETE FROM trade_lists WHERE id = ?').run(id).changes > 0;
  })();
}

export function setListItem(
  db: Db,
  listId: number,
  item: {
    cardId: string;
    finish: 'nonfoil' | 'foil' | 'etched';
    condition?: string;
    quantity: number;
  },
): void {
  if (!db.prepare('SELECT 1 FROM trade_lists WHERE id = ?').get(listId))
    throw new PlatformError('Lista no encontrada.');
  if (!db.prepare('SELECT 1 FROM cards WHERE id = ?').get(item.cardId))
    throw new PlatformError('Carta no encontrada.');
  if (!Number.isInteger(item.quantity) || item.quantity < 0)
    throw new PlatformError('Cantidad no válida.');
  const condition = item.condition ?? 'NM';
  if (item.quantity === 0) {
    db.prepare(
      'DELETE FROM trade_list_items WHERE list_id = ? AND card_id = ? AND finish = ? AND condition = ?',
    ).run(listId, item.cardId, item.finish, condition);
    return;
  }
  db.prepare(
    `INSERT INTO trade_list_items (list_id, card_id, finish, condition, quantity) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(list_id, card_id, finish, condition) DO UPDATE SET quantity = excluded.quantity`,
  ).run(listId, item.cardId, item.finish, condition, item.quantity);
}

export function listTradeLists(
  db: Db,
): Array<{ id: number; name: string; createdAt: string; items: number }> {
  return (
    db
      .prepare(
        `SELECT l.id, l.name, l.created_at, COALESCE(SUM(i.quantity), 0) AS items FROM trade_lists l
         LEFT JOIN trade_list_items i ON i.list_id = l.id GROUP BY l.id ORDER BY l.id DESC`,
      )
      .all() as Array<{ id: number; name: string; created_at: string; items: number }>
  ).map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, items: r.items }));
}

export interface CardComparison {
  cardId: string;
  finish: string;
  condition: string;
  quantity: number;
  name: string;
  setCode: string;
  perPlatform: Array<{ platformId: string; unitCents: number | null; net: NetBreakdown | null }>;
  bestPlatformId: string | null;
}

export interface ListComparison {
  listId: number;
  name: string;
  platforms: Platform[];
  cards: CardComparison[];
  /** Vender toda la lista en una sola plataforma (un pedido). Las cartas sin precio en esa plataforma no cuentan. */
  totals: Array<{ platformId: string; net: NetBreakdown; missing: number }>;
  bestPlatformId: string | null;
  staleWarning: string[];
}

export function compareList(
  db: Db,
  listId: number,
  opts: { includeImpractical?: boolean } = {},
): ListComparison | null {
  const list = db.prepare('SELECT id, name FROM trade_lists WHERE id = ?').get(listId) as
    | { id: number; name: string }
    | undefined;
  if (!list) return null;
  const platforms = listPlatforms(db).filter((p) => opts.includeImpractical || p.usableFromSpain);
  const expected = expectedPriceGetter(db);
  const items = db
    .prepare(
      `SELECT i.card_id, i.finish, i.condition, i.quantity, c.name, c.set_code FROM trade_list_items i
       JOIN cards c ON c.id = i.card_id WHERE i.list_id = ? ORDER BY c.name`,
    )
    .all(listId) as Array<{
    card_id: string;
    finish: 'nonfoil' | 'foil' | 'etched';
    condition: string;
    quantity: number;
    name: string;
    set_code: string;
  }>;

  const units = new Map<string, number[]>(platforms.map((p) => [p.id, []]));
  const missing = new Map<string, number>(platforms.map((p) => [p.id, 0]));
  const cards: CardComparison[] = items.map((it) => {
    const perPlatform = platforms.map((p) => {
      const unit = expected(p, it.card_id, it.finish);
      if (unit === null) {
        missing.set(p.id, (missing.get(p.id) ?? 0) + it.quantity);
        return { platformId: p.id, unitCents: null, net: null };
      }
      const arr = units.get(p.id) as number[];
      for (let k = 0; k < it.quantity; k++) arr.push(unit);
      // Por carta: como si se vendiera sola (un pedido).
      return {
        platformId: p.id,
        unitCents: unit,
        net: netIncome(p, Array(it.quantity).fill(unit)),
      };
    });
    const best = perPlatform
      .filter((x) => x.net)
      .sort((a, b) => (b.net?.netCents ?? 0) - (a.net?.netCents ?? 0))[0];
    return {
      cardId: it.card_id,
      finish: it.finish,
      condition: it.condition,
      quantity: it.quantity,
      name: it.name,
      setCode: it.set_code,
      perPlatform,
      bestPlatformId: best?.platformId ?? null,
    };
  });
  const totals = platforms.map((p) => ({
    platformId: p.id,
    net: netIncome(p, units.get(p.id) ?? []),
    missing: missing.get(p.id) ?? 0,
  }));
  // La mejor para la lista entera, entre las que tienen precio para todas las cartas.
  const complete = totals.filter((t) => t.missing === 0 && t.net.grossCents > 0);
  const best = (complete.length ? complete : totals).sort(
    (a, b) => b.net.netCents - a.net.netCents,
  )[0];
  return {
    listId: list.id,
    name: list.name,
    platforms,
    cards,
    totals,
    bestPlatformId: best && best.net.grossCents > 0 ? best.platformId : null,
    staleWarning: platforms.filter((p) => p.stale).map((p) => p.name),
  };
}
