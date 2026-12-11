import type { Db } from '../db/connection.js';
import { listPlatforms, netIncome, type Platform } from '../platforms/service.js';
import { dayNumber, FINISH_CODE } from '../prices/compute.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';

// Simulaciones de compraventa (F1, APP-14). Operaciones imaginarias inmutables (migración 0007) que se
// evalúan con precios reales a las 2, 6 y 12 semanas, descontando las tarifas de la plataforma (APP-16),
// y se comparan con una carta de control elegida al azar en el mismo rango de precio.

export const HORIZONS = [2, 6, 12] as const;
type Finish = 'nonfoil' | 'foil' | 'etched';
type Fees = Pick<
  Platform,
  | 'commissionBp'
  | 'commissionCapCents'
  | 'fixedFeeCents'
  | 'paymentFeeBp'
  | 'paymentFixedCents'
  | 'shippingCents'
  | 'taxBp'
>;

export class SimulationError extends Error {}

/**
 * Margen neto de una operación a un horizonte.
 * - Compra: lo que cobraría vendiéndola ahora en la plataforma (neto de tarifas) menos lo que pagué.
 * - Venta: lo que cobré (neto) menos lo que cobraría vendiéndola ahora; positivo = vender fue acertado.
 */
export function tradeNet(
  side: 'buy' | 'sell',
  fees: Fees,
  unitPriceCents: number,
  unitMarketCents: number,
  quantity: number,
): number {
  const at = (unit: number) => netIncome(fees, Array(quantity).fill(unit)).netCents;
  return side === 'buy'
    ? at(unitMarketCents) - unitPriceCents * quantity
    : at(unitPriceCents) - at(unitMarketCents);
}

/**
 * Resultado de la carta de control con la misma cantidad de dinero: se «compra» (o «vende») la carta de
 * control al precio de referencia del día y se valora igual. Se escala al importe de la operación.
 */
export function controlNet(
  side: 'buy' | 'sell',
  fees: Fees,
  controlStartCents: number,
  controlMarketCents: number,
  invested: number,
): number {
  if (controlStartCents <= 0) return 0;
  const perUnit = tradeNet(side, fees, controlStartCents, controlMarketCents, 1);
  return Math.round((perUnit / controlStartCents) * invested);
}

export interface TradeInput {
  side: 'buy' | 'sell';
  cardId: string;
  finish: Finish;
  condition?: string;
  language?: string;
  quantity: number;
  priceCents: number;
  platformId: string;
  strategy?: string | null;
  reason: string;
}

/** Carta de control: al azar entre las que tienen precio el último día dentro de ±20 % del precio. */
export function pickControlCard(
  db: Db,
  cardId: string,
  priceCents: number,
  random: () => number = Math.random,
): { cardId: string; priceCents: number } | null {
  const latest = (
    db.prepare('SELECT MAX(day) AS d FROM price_history').get() as { d: number | null }
  ).d;
  if (latest === null) return null;
  const rows = db
    .prepare(
      `SELECT k.card_id, COALESCE(ph.cardmarket_cents, ph.platform_avg_cents) AS price
       FROM price_history ph JOIN card_keys k ON k.key = ph.card_key JOIN cards c ON c.id = k.card_id
       WHERE ph.day = ? AND ph.finish = 0
         AND COALESCE(ph.cardmarket_cents, ph.platform_avg_cents) BETWEEN ? AND ?
         AND c.oracle_id <> (SELECT oracle_id FROM cards WHERE id = ?)`,
    )
    .all(latest, Math.floor(priceCents * 0.8), Math.ceil(priceCents * 1.2), cardId) as Array<{
    card_id: string;
    price: number;
  }>;
  if (rows.length === 0) return null;
  const pick = rows[Math.min(rows.length - 1, Math.floor(random() * rows.length))] as {
    card_id: string;
    price: number;
  };
  return { cardId: pick.card_id, priceCents: pick.price };
}

export function recordTrade(db: Db, input: TradeInput, random?: () => number): number {
  if (!['buy', 'sell'].includes(input.side))
    throw new SimulationError('Indica si es compra o venta.');
  if (!db.prepare('SELECT 1 FROM cards WHERE id = ?').get(input.cardId))
    throw new SimulationError('Carta no encontrada.');
  if (!db.prepare('SELECT 1 FROM platforms WHERE id = ?').get(input.platformId))
    throw new SimulationError('Plataforma no encontrada.');
  if (!Number.isInteger(input.quantity) || input.quantity < 1)
    throw new SimulationError('La cantidad debe ser 1 o más.');
  if (!Number.isInteger(input.priceCents) || input.priceCents <= 0)
    throw new SimulationError('El precio debe ser mayor que 0.');
  if (!input.reason?.trim())
    throw new SimulationError('Escribe el motivo: es lo que luego se evalúa.');
  const control = pickControlCard(db, input.cardId, input.priceCents, random);
  return Number(
    db
      .prepare(
        `INSERT INTO simulated_trades (created_at, side, card_id, finish, condition, language, quantity, price_cents,
           currency, platform_id, strategy, reason, control_card_id, control_price_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'EUR', ?, ?, ?, ?, ?)`,
      )
      .run(
        new Date().toISOString(),
        input.side,
        input.cardId,
        input.finish,
        input.condition ?? 'NM',
        input.language ?? 'en',
        input.quantity,
        input.priceCents,
        input.platformId,
        input.strategy?.trim() || null,
        input.reason.trim(),
        control?.cardId ?? null,
        control?.priceCents ?? null,
      ).lastInsertRowid,
  );
}

export function addNote(db: Db, tradeId: number, text: string): void {
  if (!text.trim()) throw new SimulationError('La nota está vacía.');
  if (!db.prepare('SELECT 1 FROM simulated_trades WHERE id = ?').get(tradeId))
    throw new SimulationError('Operación no encontrada.');
  db.prepare('INSERT INTO trade_notes (trade_id, created_at, text) VALUES (?, ?, ?)').run(
    tradeId,
    new Date().toISOString(),
    text.trim(),
  );
}

/** Precio de referencia de una carta en el día guardado más cercano a `day` (hasta 4 días antes). */
function priceNear(db: Db, cardId: string, finish: Finish, day: number): number | null {
  const r = db
    .prepare(
      `SELECT ph.cardmarket_cents, ph.platform_avg_cents FROM price_history ph JOIN card_keys k ON k.key = ph.card_key
       WHERE k.card_id = ? AND ph.finish = ? AND ph.day <= ? AND ph.day >= ? ORDER BY ph.day DESC LIMIT 1`,
    )
    .get(cardId, FINISH_CODE[finish], day, day - 4) as
    | { cardmarket_cents: number | null; platform_avg_cents: number | null }
    | undefined;
  return r
    ? refPrice({ cardmarketCents: r.cardmarket_cents, platformAvgCents: r.platform_avg_cents })
    : null;
}

/** Evalúa los horizontes vencidos que tengan precio guardado de esa fecha. Solo cálculos locales. */
export function evaluateDueTrades(db: Db, now = new Date()): number {
  const platforms = new Map(listPlatforms(db).map((p) => [p.id, p]));
  const trades = db.prepare('SELECT * FROM simulated_trades').all() as Array<{
    id: number;
    created_at: string;
    side: 'buy' | 'sell';
    card_id: string;
    finish: Finish;
    quantity: number;
    price_cents: number;
    platform_id: string;
    control_card_id: string | null;
    control_price_cents: number | null;
  }>;
  const done = db.prepare(
    'SELECT 1 FROM trade_evaluations WHERE trade_id = ? AND horizon_weeks = ?',
  );
  const insert = db.prepare(
    `INSERT INTO trade_evaluations (trade_id, horizon_weeks, evaluated_at, market_price_cents, net_result_cents, control_net_result_cents)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  let count = 0;
  for (const t of trades) {
    const fees = platforms.get(t.platform_id);
    if (!fees) continue;
    for (const h of HORIZONS) {
      const due = new Date(new Date(t.created_at).getTime() + h * 7 * 86_400_000);
      if (due > now || done.get(t.id, h)) continue;
      const day = dayNumber(due.toISOString().slice(0, 10));
      const market = priceNear(db, t.card_id, t.finish, day);
      if (market === null) continue;
      const net = tradeNet(t.side, fees, t.price_cents, market, t.quantity);
      let control: number | null = null;
      if (t.control_card_id && t.control_price_cents) {
        const cm = priceNear(db, t.control_card_id, 'nonfoil', day);
        if (cm !== null)
          control = controlNet(t.side, fees, t.control_price_cents, cm, t.price_cents * t.quantity);
      }
      insert.run(t.id, h, now.toISOString(), market, net, control);
      count++;
    }
  }
  return count;
}

export interface TradeView {
  id: number;
  createdAt: string;
  side: 'buy' | 'sell';
  cardId: string;
  finish: Finish;
  name: string;
  setCode: string;
  condition: string;
  quantity: number;
  priceCents: number;
  platformId: string;
  platformName: string;
  strategy: string | null;
  reason: string;
  controlName: string | null;
  controlPriceCents: number | null;
  currentPriceCents: number | null;
  evaluations: Array<{
    horizonWeeks: number;
    marketPriceCents: number;
    netResultCents: number;
    controlNetResultCents: number | null;
  }>;
  notes: Array<{ createdAt: string; text: string }>;
}

export function listTrades(db: Db): TradeView[] {
  const price = currentPriceGetter(db);
  const rows = db
    .prepare(
      `SELECT t.*, c.name, c.set_code, p.name AS platform_name, cc.name AS control_name
       FROM simulated_trades t JOIN cards c ON c.id = t.card_id JOIN platforms p ON p.id = t.platform_id
       LEFT JOIN cards cc ON cc.id = t.control_card_id ORDER BY t.id DESC`,
    )
    .all() as Array<Record<string, unknown>>;
  const evals = db.prepare(
    'SELECT * FROM trade_evaluations WHERE trade_id = ? ORDER BY horizon_weeks',
  );
  const notes = db.prepare(
    'SELECT created_at, text FROM trade_notes WHERE trade_id = ? ORDER BY id',
  );
  return rows.map((r) => ({
    id: r.id as number,
    createdAt: r.created_at as string,
    side: r.side as 'buy' | 'sell',
    cardId: r.card_id as string,
    finish: r.finish as Finish,
    name: r.name as string,
    setCode: r.set_code as string,
    condition: r.condition as string,
    quantity: r.quantity as number,
    priceCents: r.price_cents as number,
    platformId: r.platform_id as string,
    platformName: r.platform_name as string,
    strategy: (r.strategy as string | null) ?? null,
    reason: r.reason as string,
    controlName: (r.control_name as string | null) ?? null,
    controlPriceCents: (r.control_price_cents as number | null) ?? null,
    currentPriceCents: refPrice(price(r.card_id as string, r.finish as Finish)),
    evaluations: (evals.all(r.id) as Array<Record<string, number | null>>).map((e) => ({
      horizonWeeks: e.horizon_weeks as number,
      marketPriceCents: e.market_price_cents as number,
      netResultCents: e.net_result_cents as number,
      controlNetResultCents: e.control_net_result_cents ?? null,
    })),
    notes: (notes.all(r.id) as Array<{ created_at: string; text: string }>).map((n) => ({
      createdAt: n.created_at,
      text: n.text,
    })),
  }));
}

export interface Dashboard {
  trades: number;
  evaluated: number;
  netCents: number;
  hitRate: number | null;
  beatControlRate: number | null;
  byStrategy: Array<{ strategy: string; trades: number; netCents: number; hitRate: number | null }>;
}

/** Panel: para cada operación cuenta su evaluación más larga disponible. */
export function dashboard(trades: TradeView[]): Dashboard {
  const evaluated = trades
    .map((t) => ({ t, e: t.evaluations.at(-1) }))
    .filter((x): x is { t: TradeView; e: TradeView['evaluations'][number] } => Boolean(x.e));
  const hits = evaluated.filter((x) => x.e.netResultCents > 0).length;
  const withControl = evaluated.filter((x) => x.e.controlNetResultCents !== null);
  const beat = withControl.filter(
    (x) => x.e.netResultCents > (x.e.controlNetResultCents as number),
  ).length;
  const groups = new Map<string, typeof evaluated>();
  for (const x of evaluated) {
    const k = x.t.strategy ?? 'Sin estrategia';
    groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  return {
    trades: trades.length,
    evaluated: evaluated.length,
    netCents: evaluated.reduce((s, x) => s + x.e.netResultCents, 0),
    hitRate: evaluated.length ? hits / evaluated.length : null,
    beatControlRate: withControl.length ? beat / withControl.length : null,
    byStrategy: [...groups.entries()].map(([strategy, xs]) => ({
      strategy,
      trades: xs.length,
      netCents: xs.reduce((s, x) => s + x.e.netResultCents, 0),
      hitRate: xs.filter((x) => x.e.netResultCents > 0).length / xs.length,
    })),
  };
}
