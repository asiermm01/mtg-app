import type { Db } from '../db/connection.js';
import { dayNumber, FINISH_CODE } from '../prices/compute.js';
import { refPrice } from '../prices/current.js';
import {
  type BacktestResult,
  backtest,
  cardStatic,
  FEATURES,
  featuresAt,
  loadDataset,
  MODEL_VERSION,
  predictLogit,
} from './model.js';

export const SPEC_HORIZONS = [2, 6, 12] as const;
export const DEFAULT_THRESHOLD = 0.1;

export class SpeculationError extends Error {}

/** Ejecuta el backtesting de los tres horizontes y guarda cada resultado en model_runs. */
export function runBacktests(
  db: Db,
  opts: { threshold?: number; minCents?: number; maxCards?: number } = {},
): Array<BacktestResult & { runId: number }> {
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const data = loadDataset(db, { minCents: opts.minCents ?? 200, maxCards: opts.maxCards ?? 3000 });
  const insert = db.prepare(
    "INSERT INTO model_runs (created_at, model_version, kind, params, metrics) VALUES (?, ?, 'backtest', ?, ?)",
  );
  return SPEC_HORIZONS.map((h) => {
    const r = backtest(data, h, threshold);
    const { final, ...metrics } = r;
    const runId = Number(
      insert.run(
        new Date().toISOString(),
        MODEL_VERSION,
        JSON.stringify({
          horizonWeeks: h,
          threshold,
          features: FEATURES,
          cards: data.series.size,
          final,
        }),
        JSON.stringify(metrics),
      ).lastInsertRowid,
    );
    return { ...r, runId };
  });
}

interface RunRow {
  id: number;
  created_at: string;
  params: string;
  metrics: string;
}

export function latestRuns(db: Db): Array<BacktestResult & { runId: number; createdAt: string }> {
  return SPEC_HORIZONS.flatMap((h) => {
    const r = db
      .prepare(
        `SELECT id, created_at, params, metrics FROM model_runs
         WHERE kind = 'backtest' AND model_version = ? AND json_extract(params, '$.horizonWeeks') = ?
         ORDER BY id DESC LIMIT 1`,
      )
      .get(MODEL_VERSION, h) as RunRow | undefined;
    if (!r) return [];
    const params = JSON.parse(r.params) as { final: BacktestResult['final'] };
    return [
      {
        ...(JSON.parse(r.metrics) as BacktestResult),
        final: params.final,
        runId: r.id,
        createdAt: r.created_at,
      },
    ];
  });
}

export interface CardForecast {
  horizonWeeks: number;
  threshold: number;
  runId: number;
  /** Null si el modelo no tiene validación suficiente: no se muestran probabilidades sin acierto histórico. */
  probabilityUp: number | null;
  probabilityDown: number | null;
  baseRateUp: number | null;
  baseRateDown: number | null;
  validated: boolean;
  betterThanBaseline: { up: boolean; down: boolean } | null;
  note: string;
}

export function forecastCard(
  db: Db,
  cardId: string,
): { features: Record<string, number> | null; forecasts: CardForecast[] } {
  const c = cardStatic(db, cardId);
  if (!c) throw new SpeculationError('Carta no encontrada.');
  const latest = (
    db.prepare('SELECT MAX(day) AS d FROM price_history').get() as { d: number | null }
  ).d;
  const x = latest === null ? null : featuresAt(c.series, c.info, latest);
  const forecasts = latestRuns(db).map((run) => {
    const validated = run.status === 'ok' && Boolean(run.final && run.up && run.down);
    const note = !validated
      ? run.message
      : !x
        ? 'Esta carta no tiene 30 días de historial de precios (acabado normal).'
        : run.up?.betterThanBaseline || run.down?.betterThanBaseline
          ? 'Probabilidad del modelo, con su acierto histórico al lado.'
          : 'Ojo: en el backtesting el modelo no mejora a la línea base.';
    return {
      horizonWeeks: run.horizonWeeks,
      threshold: run.threshold,
      runId: run.runId,
      probabilityUp: validated && x && run.final ? predictLogit(run.final.up, x) : null,
      probabilityDown: validated && x && run.final ? predictLogit(run.final.down, x) : null,
      baseRateUp: run.up?.baseRateTrain ?? null,
      baseRateDown: run.down?.baseRateTrain ?? null,
      validated,
      betterThanBaseline:
        run.up && run.down
          ? { up: run.up.betterThanBaseline, down: run.down.betterThanBaseline }
          : null,
      note,
    };
  });
  return {
    features: x
      ? Object.fromEntries(FEATURES.map((f, i) => [f, Number((x[i] ?? 0).toFixed(4))]))
      : null,
    forecasts,
  };
}

/** Guarda una predicción del modelo para medirla al vencer. */
export function savePrediction(
  db: Db,
  input: { cardId: string; horizonWeeks: number; direction: 'up' | 'down' },
): number {
  const { forecasts, features } = forecastCard(db, input.cardId);
  const f = forecasts.find((x) => x.horizonWeeks === input.horizonWeeks);
  const p = input.direction === 'up' ? f?.probabilityUp : f?.probabilityDown;
  if (!f || p === null || p === undefined)
    throw new SpeculationError('No hay una predicción validada para ese horizonte.');
  const price = db
    .prepare(
      `SELECT ph.cardmarket_cents, ph.platform_avg_cents FROM price_history ph JOIN card_keys k ON k.key = ph.card_key
       WHERE k.card_id = ? AND ph.finish = 0 ORDER BY ph.day DESC LIMIT 1`,
    )
    .get(input.cardId) as
    | { cardmarket_cents: number | null; platform_avg_cents: number | null }
    | undefined;
  const start = price
    ? refPrice({
        cardmarketCents: price.cardmarket_cents,
        platformAvgCents: price.platform_avg_cents,
      })
    : null;
  if (start === null) throw new SpeculationError('La carta no tiene precio.');
  const better = input.direction === 'up' ? f.betterThanBaseline?.up : f.betterThanBaseline?.down;
  const now = new Date();
  return Number(
    db
      .prepare(
        `INSERT INTO predictions (created_at, origin, origin_ref, card_id, finish, horizon_weeks, direction, threshold_pct_bp,
           probability, reliability, rationale, price_at_creation_cents, due_at)
         VALUES (?, 'model', ?, ?, 'nonfoil', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        now.toISOString(),
        f.runId,
        input.cardId,
        input.horizonWeeks,
        input.direction,
        Math.round(f.threshold * 10_000),
        p,
        better ? 'probable' : 'posible',
        JSON.stringify({ features, model: MODEL_VERSION }),
        start,
        new Date(now.getTime() + input.horizonWeeks * 7 * 86_400_000).toISOString(),
      ).lastInsertRowid,
  );
}

/** Resuelve las predicciones vencidas (de cualquier origen) con el precio guardado de su fecha. */
export function resolvePredictions(db: Db, now = new Date()): number {
  const due = db
    .prepare('SELECT * FROM predictions WHERE resolved_at IS NULL AND due_at <= ?')
    .all(now.toISOString()) as Array<{
    id: number;
    card_id: string;
    finish: 'nonfoil' | 'foil' | 'etched';
    direction: 'up' | 'down' | 'flat';
    threshold_pct_bp: number;
    price_at_creation_cents: number;
    due_at: string;
  }>;
  const near = db.prepare(
    `SELECT ph.cardmarket_cents, ph.platform_avg_cents FROM price_history ph JOIN card_keys k ON k.key = ph.card_key
     WHERE k.card_id = ? AND ph.finish = ? AND ph.day <= ? AND ph.day >= ? ORDER BY ph.day DESC LIMIT 1`,
  );
  const update = db.prepare(
    'UPDATE predictions SET resolved_at = ?, outcome_price_cents = ?, hit = ? WHERE id = ?',
  );
  let n = 0;
  for (const p of due) {
    const day = dayNumber(p.due_at.slice(0, 10));
    const r = near.get(p.card_id, FINISH_CODE[p.finish], day, day - 4) as
      | { cardmarket_cents: number | null; platform_avg_cents: number | null }
      | undefined;
    const price = r
      ? refPrice({ cardmarketCents: r.cardmarket_cents, platformAvgCents: r.platform_avg_cents })
      : null;
    if (price === null) continue;
    const change = price / p.price_at_creation_cents - 1;
    const thr = p.threshold_pct_bp / 10_000;
    const hit =
      p.direction === 'up'
        ? change >= thr
        : p.direction === 'down'
          ? change <= -thr
          : Math.abs(change) < thr;
    update.run(now.toISOString(), price, hit ? 1 : 0, p.id);
    n++;
  }
  return n;
}

export function predictionStats(db: Db): {
  byOrigin: Array<{ origin: string; total: number; resolved: number; hits: number }>;
  recent: Array<Record<string, unknown>>;
} {
  return {
    byOrigin: db
      .prepare(
        `SELECT origin, COUNT(*) AS total, COUNT(resolved_at) AS resolved, COALESCE(SUM(hit), 0) AS hits
         FROM predictions GROUP BY origin ORDER BY origin`,
      )
      .all() as Array<{ origin: string; total: number; resolved: number; hits: number }>,
    recent: db
      .prepare(
        `SELECT p.id, p.created_at, p.origin, c.name, p.horizon_weeks, p.direction, p.threshold_pct_bp, p.probability,
                p.reliability, p.price_at_creation_cents, p.due_at, p.resolved_at, p.outcome_price_cents, p.hit
         FROM predictions p JOIN cards c ON c.id = p.card_id ORDER BY p.id DESC LIMIT 50`,
      )
      .all() as Array<Record<string, unknown>>,
  };
}
