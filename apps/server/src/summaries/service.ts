import type { Db } from '../db/connection.js';
import { findMovers, type Mover } from '../movers/service.js';
import { archetypeTrends, risingCommanderCards } from '../usage/service.js';

// Resúmenes periódicos (R8, APP-13). Las cifras salen de consultas deterministas, sin IA, y se generan
// solas al abrir la sección si toca (semanal y mensual) o cuando se piden. El análisis redactado con IA
// es aparte y solo por orden directa (D3), en summaries/analysis.ts.

export type Period = 'week' | 'month' | 'half_year';
export const PERIOD_DAYS: Record<Period, 7 | 30 | 180> = { week: 7, month: 30, half_year: 180 };

export interface SummaryMover {
  cardId: string;
  finish: string;
  name: string;
  setCode: string;
  fromCents: number;
  toCents: number;
  changeCents: number;
  changeBasisPoints: number;
  inCollection: number;
}

export interface SummaryData {
  period: Period;
  windowDays: number;
  priceDataFrom: string | null;
  priceDataTo: string | null;
  enoughHistory: boolean;
  market: { up: SummaryMover[]; down: SummaryMover[] };
  collection: { up: SummaryMover[]; down: SummaryMover[] };
  collectionValue: {
    reviewsInPeriod: number;
    firstReviewDate: string | null;
    lastReviewDate: string | null;
    fromCents: number | null;
    toCents: number | null;
    changeCents: number | null;
  };
  risingCommander: Array<{ name: string; fromRank: number; toRank: number; gained: number }>;
  archetypes: Array<{
    archetype: string;
    format: string;
    share: number;
    change: number | null;
    date: string;
  }>;
}

export interface Summary {
  id: number;
  period: Period;
  periodStart: string;
  periodEnd: string;
  createdAt: string;
  data: SummaryData;
  narrative: Narrative | null;
}

export interface Narrative {
  text: string;
  recommendations: Array<{
    cardId: string;
    name: string;
    action: 'comprar' | 'vender' | 'mantener';
    reason: string;
    horizonWeeks: number;
    risks: string[];
    reliability: 'confirmado' | 'probable' | 'posible';
    predictionId: number | null;
  }>;
  /** Cifras del texto que no aparecen en los datos (deberían ser cero). */
  unverifiedNumbers: string[];
  costCents: number | null;
}

function slim(m: Mover): SummaryMover {
  return {
    cardId: m.cardId,
    finish: m.finish,
    name: m.name,
    setCode: m.setCode,
    fromCents: m.fromCents,
    toCents: m.toCents,
    changeCents: m.changeCents,
    changeBasisPoints: m.changeBasisPoints,
    inCollection: m.inCollection,
  };
}

/** Calcula las cifras de un periodo. Solo lectura y sin IA. */
export function computeSummaryData(db: Db, period: Period, now = new Date()): SummaryData {
  const windowDays = PERIOD_DAYS[period];
  const market = findMovers(db, { windowDays, scope: 'market', minCents: 200, limit: 10 });
  const collection = findMovers(db, { windowDays, scope: 'collection', minCents: 0, limit: 10 });
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();
  const reviews = db
    .prepare(
      'SELECT created_at, total_cardmarket_cents FROM price_checks WHERE created_at >= ? ORDER BY id',
    )
    .all(since) as Array<{ created_at: string; total_cardmarket_cents: number }>;
  const first = reviews[0];
  const last = reviews.at(-1);
  const rising = risingCommanderCards(db, { days: windowDays, maxRank: 5000, limit: 10 });
  return {
    period,
    windowDays,
    priceDataFrom: market.enoughHistory
      ? (market.up[0]?.fromDate ?? market.down[0]?.fromDate ?? null)
      : null,
    priceDataTo: market.latestDate,
    enoughHistory: market.enoughHistory,
    market: { up: market.up.map(slim), down: market.down.map(slim) },
    collection: { up: collection.up.map(slim), down: collection.down.map(slim) },
    collectionValue: {
      reviewsInPeriod: reviews.length,
      firstReviewDate: first?.created_at.slice(0, 10) ?? null,
      lastReviewDate: last?.created_at.slice(0, 10) ?? null,
      fromCents: first?.total_cardmarket_cents ?? null,
      toCents: last?.total_cardmarket_cents ?? null,
      changeCents:
        first && last && reviews.length > 1
          ? last.total_cardmarket_cents - first.total_cardmarket_cents
          : null,
    },
    risingCommander: rising.cards.map((c) => ({
      name: c.name,
      fromRank: c.fromRank,
      toRank: c.toRank,
      gained: c.gained,
    })),
    archetypes: archetypeTrends(db)
      .slice(0, 15)
      .map((a) => ({
        archetype: a.archetype,
        format: a.format,
        share: a.share,
        change: a.change,
        date: a.date,
      })),
  };
}

export function createSummary(db: Db, period: Period, now = new Date()): Summary {
  const data = computeSummaryData(db, period, now);
  const end = now.toISOString().slice(0, 10);
  const start = new Date(now.getTime() - PERIOD_DAYS[period] * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const id = Number(
    db
      .prepare(
        'INSERT INTO summaries (period, period_start, period_end, created_at, data) VALUES (?, ?, ?, ?, ?)',
      )
      .run(period, start, end, now.toISOString(), JSON.stringify(data)).lastInsertRowid,
  );
  return getSummary(db, id) as Summary;
}

/**
 * Generación automática sin IA ni descargas: semanal si no hay ninguna de los últimos 7 días
 * y mensual si no hay ninguna de los últimos 30. Se llama al abrir la sección.
 */
export function ensurePeriodicSummaries(db: Db, now = new Date()): Summary[] {
  const created: Summary[] = [];
  for (const period of ['week', 'month'] as const) {
    const since = new Date(now.getTime() - PERIOD_DAYS[period] * 86_400_000).toISOString();
    const recent = db
      .prepare('SELECT 1 FROM summaries WHERE period = ? AND created_at >= ? LIMIT 1')
      .get(period, since);
    if (!recent) created.push(createSummary(db, period, now));
  }
  return created;
}

interface Row {
  id: number;
  period: Period;
  period_start: string;
  period_end: string;
  created_at: string;
  data: string;
  narrative: string | null;
}

function toSummary(r: Row): Summary {
  return {
    id: r.id,
    period: r.period,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    createdAt: r.created_at,
    data: JSON.parse(r.data) as SummaryData,
    narrative: r.narrative ? (JSON.parse(r.narrative) as Narrative) : null,
  };
}

export function getSummary(db: Db, id: number): Summary | null {
  const r = db.prepare('SELECT * FROM summaries WHERE id = ?').get(id) as Row | undefined;
  return r ? toSummary(r) : null;
}

export function listSummaries(db: Db, limit = 30): Summary[] {
  return (db.prepare('SELECT * FROM summaries ORDER BY id DESC LIMIT ?').all(limit) as Row[]).map(
    toSummary,
  );
}

/** Todas las cifras que aparecen en los datos, en los formatos en que se pueden citar. */
export function allowedNumbers(data: SummaryData): Set<string> {
  const out = new Set<string>();
  const add = (n: number | null | undefined) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return;
    out.add(String(Math.abs(n)));
    out.add(Math.abs(n).toFixed(2));
    out.add(Math.abs(n).toFixed(1));
    out.add(String(Math.round(Math.abs(n))));
  };
  const money = (c: number | null | undefined) =>
    c === null || c === undefined ? undefined : add(c / 100);
  const visit = (v: unknown, key = ''): void => {
    if (typeof v === 'number') {
      if (/Cents$/.test(key)) money(v);
      else if (/BasisPoints$/.test(key)) add(v / 100);
      else if (key === 'share' || key === 'change') add(v * 100);
      else add(v);
    } else if (Array.isArray(v)) {
      for (const x of v) visit(x, key);
    } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) visit(x, k);
  };
  visit(data);
  // Plazos y periodos que se citan sin estar en las cifras.
  for (const n of [1, 2, 6, 7, 12, 26, 30, 180]) out.add(String(n));
  return out;
}

/** Cifras del texto que no salen de los datos (se ignoran años y fechas). */
export function findUnverifiedNumbers(text: string, data: SummaryData): string[] {
  const allowed = allowedNumbers(data);
  const found = text
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, ' ')
    .match(/\d+(?:[.,]\d+)?/g);
  if (!found) return [];
  const bad = new Set<string>();
  for (const raw of found) {
    const n = raw.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.');
    if (/^20\d\d$/.test(n)) continue;
    const num = Number(n);
    const forms = [n, String(num), num.toFixed(2), num.toFixed(1), String(Math.round(num))];
    if (!forms.some((f) => allowed.has(f))) bad.add(raw);
  }
  return [...bad];
}
