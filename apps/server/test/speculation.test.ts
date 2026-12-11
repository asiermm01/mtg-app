import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import { dayNumber } from '../src/prices/compute.js';
import {
  auc,
  backtest,
  brier,
  type CardStatic,
  type Dataset,
  featuresAt,
  labelAt,
  predictLogit,
  priceAt,
  trainLogit,
} from '../src/speculation/model.js';
import {
  forecastCard,
  resolvePredictions,
  runBacktests,
  savePrediction,
} from '../src/speculation/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
const info: CardStatic = { reserved: false, releaseDays: [0], ranks: [] };

/** Generador pseudoaleatorio determinista. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 2 ** 32;
    return s / 2 ** 32;
  };
}

/** Mercado sintético con inercia: lo que sube en el último mes tiende a seguir subiendo. */
function syntheticDataset(cards: number, days: number): Dataset {
  const r = rng(42);
  const series = new Map<string, Array<[number, number]>>();
  const statics = new Map<string, CardStatic>();
  for (let c = 0; c < cards; c++) {
    let p = 500 + r() * 2000;
    let drift = (r() - 0.5) * 0.01;
    const s: Array<[number, number]> = [];
    for (let d = 0; d < days; d++) {
      if (d % 45 === 0) drift = (r() - 0.5) * 0.012;
      p *= Math.exp(drift + (r() - 0.5) * 0.01);
      s.push([1000 + d, Math.round(p)]);
    }
    series.set(`c${c}`, s);
    statics.set(`c${c}`, info);
  }
  return { series, statics, latestDay: 1000 + days - 1 };
}

describe('modelo (sin datos del futuro)', () => {
  it('las variables solo miran hacia atrás y la etiqueta hacia delante', () => {
    const s: Array<[number, number]> = Array.from({ length: 60 }, (_, i) => [i, 100 + i]);
    expect(priceAt(s, 10.5)).toEqual([10, 110]);
    const x = featuresAt(s, info, 40) as number[];
    expect(x[0]).toBeCloseTo(Math.log(140 / 133));
    expect(x[1]).toBeCloseTo(Math.log(140 / 110));
    // Cambiar el futuro no cambia las variables de hoy.
    const future = s.map(([d, p]) => [d, d > 40 ? p * 3 : p] as [number, number]);
    expect(featuresAt(future, info, 40)).toEqual(x);
    expect(labelAt(future, 40, 14, 0.1)).toEqual({ up: 1, down: 0 });
    expect(featuresAt(s, info, 20)).toBeNull();
  });

  it('métricas: Brier y AUC', () => {
    expect(brier([1, 0], [1, 0])).toBe(0);
    expect(brier([0.5, 0.5], [1, 0])).toBe(0.25);
    expect(auc([0.9, 0.1], [1, 0])).toBe(1);
    expect(auc([0.5], [1])).toBeNull();
  });

  it('la regresión aprende una relación clara', () => {
    const xs = Array.from({ length: 400 }, (_, i) => [i % 2 ? 1 : -1, (i % 7) / 7]);
    const ys = xs.map((x) => ((x[0] as number) > 0 ? 1 : 0));
    const m = trainLogit(xs, ys);
    expect(predictLogit(m, [1, 0.5])).toBeGreaterThan(0.8);
    expect(predictLogit(m, [-1, 0.5])).toBeLessThan(0.2);
  });

  it('backtesting cronológico: compara con la línea base y avisa si falta historial', () => {
    const r = backtest(syntheticDataset(120, 200), 2, 0.05);
    expect(r.status).toBe('ok');
    expect(r.trainSamples).toBeGreaterThan(200);
    expect(r.up?.brierBaseline).toBeGreaterThan(0);
    // Con inercia en los datos, el modelo debería superar a la línea base al menos en subidas.
    expect(r.up?.betterThanBaseline).toBe(true);
    expect((r.trainUntil as string) < (r.testFrom as string)).toBe(true);
    const short = backtest(syntheticDataset(50, 60), 12, 0.1);
    expect(short.status).toBe('insufficient_data');
    expect(short.message).toMatch(/más historial/);
  });
});

describe('servicio', () => {
  let db: Db;
  beforeEach(async () => {
    db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-spe-')), 'mtg.db'));
    runMigrations(db);
    seedSettings(db);
    await importScryfallFile(db, FIXTURE);
  });

  it('sin backtesting validado no se muestran probabilidades', async () => {
    const bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
    const runs = runBacktests(db);
    expect(runs.every((r) => r.status === 'insufficient_data')).toBe(true);
    const f = forecastCard(db, bolt);
    expect(f.forecasts.every((x) => x.probabilityUp === null && !x.validated)).toBe(true);
    expect(() => savePrediction(db, { cardId: bolt, horizonWeeks: 2, direction: 'up' })).toThrow(
      /validada/,
    );
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const res = (await app.inject({ url: '/api/speculation' })).json() as { runs: unknown[] };
    expect(res.runs).toHaveLength(3);
    await app.close();
  });

  it('resuelve predicciones vencidas de cualquier origen', () => {
    const bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
    const key = (
      db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(bolt) as { key: number }
    ).key;
    const due = new Date(Date.now() - 86_400_000).toISOString();
    db.prepare(
      `INSERT INTO predictions (created_at, origin, card_id, finish, horizon_weeks, direction, threshold_pct_bp, reliability,
         rationale, price_at_creation_cents, due_at) VALUES (?, 'model', ?, 'nonfoil', 2, 'up', 1000, 'posible', '{}', 1000, ?)`,
    ).run(due, bolt, due);
    expect(resolvePredictions(db)).toBe(0);
    db.prepare('INSERT INTO price_history VALUES (?, 0, ?, 1150, NULL)').run(
      key,
      dayNumber(due.slice(0, 10)),
    );
    expect(resolvePredictions(db)).toBe(1);
    expect(db.prepare('SELECT hit, outcome_price_cents FROM predictions').get()).toEqual({
      hit: 1,
      outcome_price_cents: 1150,
    });
  });
});
