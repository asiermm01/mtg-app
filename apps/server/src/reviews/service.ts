import type { Db } from '../db/connection.js';
import { dateFromDay, FINISH_CODE } from '../prices/compute.js';
import { readSetting } from '../prices/store.js';

// Revisión de precios (R3, APP-08). Cada revisión es un registro inmutable (migración 0005) con el
// precio de cada carta de la colección, de favoritos y de proxies, tomado de los datos ya descargados
// (price_history y price_latest). No hace ninguna llamada externa.

type Finish = 'nonfoil' | 'foil' | 'etched';

export interface ReviewItem {
  cardId: string;
  finish: Finish;
  qty: number;
  isFavorite: boolean;
  isProxy: boolean;
  cardmarketCents: number | null;
  platformAvgCents: number | null;
}

export interface ReviewSummary {
  id: number;
  createdAt: string;
  dataDate: string;
  totalCardmarketCents: number;
  totalPlatformAvgCents: number;
  unpricedCount: number;
  itemCount: number;
  note: string | null;
}

export interface ItemChange {
  cardId: string;
  finish: Finish;
  qty: number;
  isFavorite: boolean;
  isProxy: boolean;
  before: number | null;
  after: number | null;
  /** Cambio por unidad con el precio de Cardmarket (o la media si falta en alguna de las dos). */
  unitChangeCents: number | null;
  /** Cambio por unidad × cantidad en la colección (0 si la carta no está en la colección). */
  totalChangeCents: number | null;
  changeBasisPoints: number | null;
  highlighted: boolean;
}

/** Precio de referencia de una entrada: Cardmarket y, si falta, la media de plataformas. */
function ref(item: Pick<ReviewItem, 'cardmarketCents' | 'platformAvgCents'>): number | null {
  return item.cardmarketCents ?? item.platformAvgCents;
}

/**
 * Variaciones entre dos revisiones. Compara el mismo tipo de precio en ambas: Cardmarket si las dos
 * lo tienen; si no, la media. `thresholdCents` marca los cambios por unidad iguales o mayores (D7).
 */
export function diffItems(
  before: ReviewItem[],
  after: ReviewItem[],
  thresholdCents: number,
): ItemChange[] {
  const prev = new Map(before.map((i) => [`${i.cardId}|${i.finish}`, i]));
  return after.map((a) => {
    const b = prev.get(`${a.cardId}|${a.finish}`);
    let from: number | null = null;
    let to: number | null = null;
    if (b) {
      if (a.cardmarketCents !== null && b.cardmarketCents !== null) {
        from = b.cardmarketCents;
        to = a.cardmarketCents;
      } else if (a.platformAvgCents !== null && b.platformAvgCents !== null) {
        from = b.platformAvgCents;
        to = a.platformAvgCents;
      } else {
        from = ref(b);
        to = ref(a);
      }
    } else {
      to = ref(a);
    }
    const unit = from !== null && to !== null ? to - from : null;
    return {
      cardId: a.cardId,
      finish: a.finish,
      qty: a.qty,
      isFavorite: a.isFavorite,
      isProxy: a.isProxy,
      before: from,
      after: to,
      unitChangeCents: unit,
      totalChangeCents: unit === null ? null : unit * a.qty,
      changeBasisPoints: unit === null || !from ? null : Math.round((unit / from) * 10_000),
      highlighted: unit !== null && Math.abs(unit) >= thresholdCents,
    };
  });
}

export function totalsOf(items: ReviewItem[]): {
  cardmarket: number;
  average: number;
  unpriced: number;
} {
  let cardmarket = 0;
  let average = 0;
  let unpriced = 0;
  for (const i of items) {
    if (i.qty === 0) continue;
    if (i.cardmarketCents !== null) cardmarket += i.cardmarketCents * i.qty;
    if (i.platformAvgCents !== null) average += i.platformAvgCents * i.qty;
    if (i.cardmarketCents === null && i.platformAvgCents === null) unpriced += i.qty;
  }
  return { cardmarket, average, unpriced };
}

interface Target {
  cardId: string;
  finish: Finish;
  qty: number;
  isFavorite: boolean;
  isProxy: boolean;
}

/** Cartas a revisar: colección (sumando cantidades), favoritos y proxies (D6: edición preferida o la más barata). */
function collectTargets(db: Db): Target[] {
  const map = new Map<string, Target>();
  const get = (cardId: string, finish: Finish) => {
    const k = `${cardId}|${finish}`;
    let t = map.get(k);
    if (!t) {
      t = { cardId, finish, qty: 0, isFavorite: false, isProxy: false };
      map.set(k, t);
    }
    return t;
  };
  for (const r of db
    .prepare(
      'SELECT card_id, finish, SUM(quantity) AS qty FROM collection_items GROUP BY card_id, finish',
    )
    .all() as Array<{ card_id: string; finish: Finish; qty: number }>) {
    get(r.card_id, r.finish).qty += r.qty;
  }
  for (const r of db.prepare('SELECT card_id, finish FROM favorites').all() as Array<{
    card_id: string;
    finish: Finish;
  }>) {
    get(r.card_id, r.finish).isFavorite = true;
  }
  const cheapest = db.prepare(
    `SELECT c.id FROM cards c
     LEFT JOIN card_keys k ON k.card_id = c.id
     LEFT JOIN price_history ph ON ph.card_key = k.key AND ph.finish = 0
       AND ph.day = (SELECT MAX(day) FROM price_history p2 WHERE p2.card_key = k.key AND p2.finish = 0)
     WHERE c.oracle_id = ? AND c.layout NOT IN ('token', 'double_faced_token', 'art_series', 'emblem')
     ORDER BY COALESCE(ph.cardmarket_cents, ph.platform_avg_cents) IS NULL,
              COALESCE(ph.cardmarket_cents, ph.platform_avg_cents), c.released_at DESC
     LIMIT 1`,
  );
  for (const r of db
    .prepare('SELECT oracle_id, preferred_card_id FROM proxy_wishlist WHERE purchased_at IS NULL')
    .all() as Array<{ oracle_id: string; preferred_card_id: string | null }>) {
    const id = r.preferred_card_id ?? (cheapest.get(r.oracle_id) as { id: string } | undefined)?.id;
    if (id) get(id, 'nonfoil').isProxy = true;
  }
  return [...map.values()];
}

export function createReview(db: Db, note: string | null = null): ReviewSummary {
  const started = new Date().toISOString();
  const targets = collectTargets(db);
  const latestHistory = db.prepare(
    `SELECT ph.day, ph.cardmarket_cents, ph.platform_avg_cents
     FROM card_keys k JOIN price_history ph ON ph.card_key = k.key AND ph.finish = ?
     WHERE k.card_id = ? ORDER BY ph.day DESC LIMIT 1`,
  );
  const perSource = db.prepare(
    `SELECT source_id, price_type, date, amount_cents, currency FROM price_latest
     WHERE card_id = ? AND finish = ?`,
  );

  let maxDay = 0;
  const sources = new Set<string>();
  const items: Array<ReviewItem & { perSource: string }> = targets.map((t) => {
    const h = latestHistory.get(FINISH_CODE[t.finish], t.cardId) as
      | { day: number; cardmarket_cents: number | null; platform_avg_cents: number | null }
      | undefined;
    if (h && h.day > maxDay) maxDay = h.day;
    const src = perSource.all(t.cardId, t.finish) as Array<{
      source_id: string;
      price_type: string;
      date: string;
      amount_cents: number;
      currency: string;
    }>;
    for (const s of src) sources.add(s.source_id);
    return {
      ...t,
      cardmarketCents: h?.cardmarket_cents ?? null,
      platformAvgCents: h?.platform_avg_cents ?? null,
      perSource: JSON.stringify(
        Object.fromEntries(
          src.map((s) => [
            `${s.source_id}:${s.price_type}`,
            { amountCents: s.amount_cents, currency: s.currency, date: s.date },
          ]),
        ),
      ),
    };
  });

  const totals = totalsOf(items);
  const dataDate = maxDay ? dateFromDay(maxDay) : started.slice(0, 10);
  const scope = {
    collection: items.filter((i) => i.qty > 0).length,
    favorites: items.filter((i) => i.isFavorite).length,
    proxies: items.filter((i) => i.isProxy).length,
  };

  const id = db.transaction(() => {
    const res = db
      .prepare(
        `INSERT INTO price_checks (created_at, scope, data_date, sources, total_cardmarket_cents,
           total_platform_avg_cents, unpriced_count, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        started,
        JSON.stringify(scope),
        dataDate,
        JSON.stringify([...sources].sort()),
        totals.cardmarket,
        totals.average,
        totals.unpriced,
        note,
      );
    const checkId = Number(res.lastInsertRowid);
    const insert = db.prepare(
      `INSERT INTO price_check_items (check_id, card_id, finish, in_collection_qty, is_favorite, is_proxy,
         cardmarket_cents, platform_avg_cents, per_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const i of items) {
      insert.run(
        checkId,
        i.cardId,
        i.finish,
        i.qty,
        i.isFavorite ? 1 : 0,
        i.isProxy ? 1 : 0,
        i.cardmarketCents,
        i.platformAvgCents,
        i.perSource,
      );
    }
    return checkId;
  })();
  return getReview(db, id) as ReviewSummary;
}

const SUMMARY_SQL = `SELECT p.id, p.created_at, p.data_date, p.total_cardmarket_cents, p.total_platform_avg_cents,
  p.unpriced_count, p.note, (SELECT COUNT(*) FROM price_check_items i WHERE i.check_id = p.id) AS item_count
  FROM price_checks p`;

interface SummaryRow {
  id: number;
  created_at: string;
  data_date: string;
  total_cardmarket_cents: number;
  total_platform_avg_cents: number;
  unpriced_count: number;
  note: string | null;
  item_count: number;
}

function toSummary(r: SummaryRow): ReviewSummary {
  return {
    id: r.id,
    createdAt: r.created_at,
    dataDate: r.data_date,
    totalCardmarketCents: r.total_cardmarket_cents,
    totalPlatformAvgCents: r.total_platform_avg_cents,
    unpricedCount: r.unpriced_count,
    itemCount: r.item_count,
    note: r.note,
  };
}

export function listReviews(db: Db): ReviewSummary[] {
  return (db.prepare(`${SUMMARY_SQL} ORDER BY p.id`).all() as SummaryRow[]).map(toSummary);
}

export function getReview(db: Db, id: number): ReviewSummary | null {
  const r = db.prepare(`${SUMMARY_SQL} WHERE p.id = ?`).get(id) as SummaryRow | undefined;
  return r ? toSummary(r) : null;
}

export function reviewItems(db: Db, id: number): ReviewItem[] {
  return (
    db
      .prepare(
        `SELECT card_id, finish, in_collection_qty, is_favorite, is_proxy, cardmarket_cents, platform_avg_cents
         FROM price_check_items WHERE check_id = ?`,
      )
      .all(id) as Array<{
      card_id: string;
      finish: Finish;
      in_collection_qty: number;
      is_favorite: number;
      is_proxy: number;
      cardmarket_cents: number | null;
      platform_avg_cents: number | null;
    }>
  ).map((r) => ({
    cardId: r.card_id,
    finish: r.finish,
    qty: r.in_collection_qty,
    isFavorite: r.is_favorite === 1,
    isProxy: r.is_proxy === 1,
    cardmarketCents: r.cardmarket_cents,
    platformAvgCents: r.platform_avg_cents,
  }));
}

export interface Comparison {
  review: ReviewSummary;
  against: ReviewSummary | null;
  totalChangeCardmarketCents: number | null;
  totalChangeAverageCents: number | null;
  items: Array<ItemChange & { name: string; setCode: string; collectorNumber: string }>;
}

/** Compara una revisión con otra (por defecto, la anterior). */
export function compareReviews(db: Db, id: number, againstId?: number): Comparison | null {
  const review = getReview(db, id);
  if (!review) return null;
  const prevId =
    againstId ??
    (
      db.prepare('SELECT MAX(id) AS id FROM price_checks WHERE id < ?').get(id) as {
        id: number | null;
      }
    ).id ??
    undefined;
  const against = prevId === undefined ? null : getReview(db, prevId);
  const threshold = readSetting(db, 'highlightAbsChangeCents', 100);
  const changes = diffItems(
    against ? reviewItems(db, against.id) : [],
    reviewItems(db, id),
    threshold,
  );
  const names = db.prepare('SELECT name, set_code, collector_number FROM cards WHERE id = ?');
  const items = changes.map((c) => {
    const n = names.get(c.cardId) as { name: string; set_code: string; collector_number: string };
    return { ...c, name: n.name, setCode: n.set_code, collectorNumber: n.collector_number };
  });
  items.sort(
    (a, b) =>
      Math.abs(b.totalChangeCents ?? b.unitChangeCents ?? 0) -
        Math.abs(a.totalChangeCents ?? a.unitChangeCents ?? 0) || a.name.localeCompare(b.name),
  );
  return {
    review,
    against,
    totalChangeCardmarketCents: against
      ? review.totalCardmarketCents - against.totalCardmarketCents
      : null,
    totalChangeAverageCents: against
      ? review.totalPlatformAvgCents - against.totalPlatformAvgCents
      : null,
    items,
  };
}

/** Historial de una carta a lo largo de las revisiones. */
export function cardReviewHistory(
  db: Db,
  cardId: string,
  finish: Finish,
): Array<{
  reviewId: number;
  date: string;
  cardmarketCents: number | null;
  platformAvgCents: number | null;
}> {
  return (
    db
      .prepare(
        `SELECT p.id, p.created_at, i.cardmarket_cents, i.platform_avg_cents
         FROM price_check_items i JOIN price_checks p ON p.id = i.check_id
         WHERE i.card_id = ? AND i.finish = ? ORDER BY p.id`,
      )
      .all(cardId, finish) as Array<{
      id: number;
      created_at: string;
      cardmarket_cents: number | null;
      platform_avg_cents: number | null;
    }>
  ).map((r) => ({
    reviewId: r.id,
    date: r.created_at.slice(0, 10),
    cardmarketCents: r.cardmarket_cents,
    platformAvgCents: r.platform_avg_cents,
  }));
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function euros(cents: number | null): string {
  return cents === null ? '' : (cents / 100).toFixed(2);
}

/** Exportación del historial completo de revisiones a CSV (una fila por carta y revisión). */
export function exportReviewsCsv(db: Db): string {
  const rows = db
    .prepare(
      `SELECT p.id, p.created_at, p.data_date, c.name, c.set_code, c.collector_number, i.finish,
              i.in_collection_qty, i.is_favorite, i.is_proxy, i.cardmarket_cents, i.platform_avg_cents
       FROM price_check_items i JOIN price_checks p ON p.id = i.check_id JOIN cards c ON c.id = i.card_id
       ORDER BY p.id, c.name`,
    )
    .all() as Array<Record<string, string | number | null>>;
  const header = [
    'revision',
    'fecha_revision',
    'fecha_precios',
    'carta',
    'set',
    'numero',
    'acabado',
    'cantidad_coleccion',
    'favorito',
    'proxy',
    'cardmarket_eur',
    'media_plataformas_eur',
  ];
  const lines = rows.map((r) =>
    [
      r.id,
      r.created_at,
      r.data_date,
      r.name,
      String(r.set_code).toUpperCase(),
      r.collector_number,
      r.finish,
      r.in_collection_qty,
      r.is_favorite ? 'sí' : 'no',
      r.is_proxy ? 'sí' : 'no',
      euros(r.cardmarket_cents as number | null),
      euros(r.platform_avg_cents as number | null),
    ]
      .map(csvCell)
      .join(','),
  );
  return `﻿${[header.join(','), ...lines].join('\n')}\n`;
}
