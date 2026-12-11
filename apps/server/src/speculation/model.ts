import type { Db } from '../db/connection.js';
import { dayNumber } from '../prices/compute.js';

// Especulación (F2, APP-15): regresión logística sencilla e interpretable, validada con backtesting
// cronológico (sin datos del futuro) y comparada siempre con una línea base ingenua (la frecuencia histórica).

export const MODEL_VERSION = 'logit-v1';
export const FEATURES = [
  'momento_7d',
  'momento_30d',
  'volatilidad_30d',
  'log_precio',
  'popularidad_commander',
  'tiene_rango_edhrec',
  'lista_reservada',
  'anos_desde_ultima_impresion',
] as const;

type Series = Array<[number, number]>; // [día, precio en céntimos]

export interface CardStatic {
  reserved: boolean;
  /** Días (número de día) de lanzamiento de todas las ediciones de la carta. */
  releaseDays: number[];
  /** Fotos del rango EDHREC: [día, rango]. */
  ranks: Array<[number, number]>;
}

/** Último punto de la serie con día ≤ d (búsqueda binaria). */
export function priceAt(series: Series, d: number): [number, number] | null {
  let lo = 0;
  let hi = series.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((series[mid] as [number, number])[0] <= d) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best >= 0 ? (series[best] as [number, number]) : null;
}

/** Variables en el día t usando solo datos hasta t. Null si no hay historial suficiente. */
export function featuresAt(series: Series, info: CardStatic, t: number): number[] | null {
  const now = priceAt(series, t);
  if (!now || now[0] < t - 4 || now[1] <= 0) return null;
  const p7 = priceAt(series, t - 7);
  const p30 = priceAt(series, t - 30);
  if (!p7 || !p30 || p30[0] < t - 40 || p7[1] <= 0 || p30[1] <= 0) return null;
  const window = series.filter(([d]) => d > t - 30 && d <= t);
  const rets: number[] = [];
  for (let i = 1; i < window.length; i++) {
    const [d0, a] = window[i - 1] as [number, number];
    const [d1, b] = window[i] as [number, number];
    if (a > 0 && b > 0) rets.push(Math.log(b / a) / Math.sqrt(Math.max(1, d1 - d0)));
  }
  const mean = rets.reduce((s, r) => s + r, 0) / (rets.length || 1);
  const vol = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length || 1));
  const rank = [...info.ranks].filter(([d]) => d <= t).sort((a, b) => b[0] - a[0])[0]?.[1];
  const released = info.releaseDays.filter((d) => d <= t);
  const last = released.length ? Math.max(...released) : null;
  return [
    Math.log(now[1] / p7[1]),
    Math.log(now[1] / p30[1]),
    vol,
    Math.log(now[1] / 100),
    rank ? -Math.log(rank) / 10 : 0,
    rank ? 1 : 0,
    info.reserved ? 1 : 0,
    last === null ? 10 : Math.min(10, (t - last) / 365),
  ];
}

export interface Sample {
  t: number;
  x: number[];
  up: 0 | 1;
  down: 0 | 1;
}

export function labelAt(
  series: Series,
  t: number,
  horizonDays: number,
  threshold: number,
): { up: 0 | 1; down: 0 | 1 } | null {
  const now = priceAt(series, t);
  const later = priceAt(series, t + horizonDays);
  if (!now || !later || later[0] < t + horizonDays - 4) return null;
  const r = later[1] / now[1] - 1;
  return { up: r >= threshold ? 1 : 0, down: r <= -threshold ? 1 : 0 };
}

export interface Logit {
  weights: number[];
  bias: number;
  means: number[];
  stds: number[];
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

/** Regresión logística con descenso de gradiente y regularización L2, sobre variables estandarizadas. */
export function trainLogit(
  xs: number[][],
  ys: number[],
  opts = { iterations: 400, rate: 0.2, l2: 0.01 },
): Logit {
  const k = xs[0]?.length ?? 0;
  const means = Array.from(
    { length: k },
    (_, j) => xs.reduce((s, x) => s + (x[j] ?? 0), 0) / (xs.length || 1),
  );
  const stds = Array.from({ length: k }, (_, j) => {
    const v = xs.reduce((s, x) => s + ((x[j] ?? 0) - (means[j] ?? 0)) ** 2, 0) / (xs.length || 1);
    return Math.sqrt(v) || 1;
  });
  const z = xs.map((x) => x.map((v, j) => (v - (means[j] ?? 0)) / (stds[j] ?? 1)));
  const w = new Array<number>(k).fill(0);
  const base = ys.reduce((s, y) => s + y, 0) / (ys.length || 1);
  let b = Math.log(Math.max(1e-6, base) / Math.max(1e-6, 1 - base));
  for (let it = 0; it < opts.iterations; it++) {
    const gw = new Array<number>(k).fill(0);
    let gb = 0;
    z.forEach((x, i) => {
      const err = sigmoid(b + x.reduce((s, v, j) => s + v * (w[j] ?? 0), 0)) - (ys[i] ?? 0);
      gb += err;
      for (let j = 0; j < k; j++) gw[j] = (gw[j] ?? 0) + err * (x[j] ?? 0);
    });
    const n = z.length || 1;
    for (let j = 0; j < k; j++)
      w[j] = (w[j] ?? 0) - opts.rate * ((gw[j] ?? 0) / n + opts.l2 * (w[j] ?? 0));
    b -= opts.rate * (gb / n);
  }
  return { weights: w, bias: b, means, stds };
}

export function predictLogit(m: Logit, x: number[]): number {
  return sigmoid(
    m.bias +
      x.reduce(
        (s, v, j) => s + ((v - (m.means[j] ?? 0)) / (m.stds[j] ?? 1)) * (m.weights[j] ?? 0),
        0,
      ),
  );
}

export function brier(ps: number[], ys: number[]): number {
  return ps.reduce((s, p, i) => s + (p - (ys[i] ?? 0)) ** 2, 0) / (ps.length || 1);
}

/** Área bajo la curva ROC (probabilidad de ordenar bien un positivo frente a un negativo). */
export function auc(ps: number[], ys: number[]): number | null {
  const pos = ps.filter((_, i) => ys[i] === 1);
  const neg = ps.filter((_, i) => ys[i] === 0);
  if (!pos.length || !neg.length) return null;
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

export interface DirectionMetrics {
  baseRateTrain: number;
  baseRateTest: number;
  brierModel: number;
  brierBaseline: number;
  auc: number | null;
  betterThanBaseline: boolean;
}

export interface BacktestResult {
  horizonWeeks: number;
  threshold: number;
  status: 'ok' | 'insufficient_data';
  message: string;
  trainSamples: number;
  testSamples: number;
  trainUntil: string | null;
  testFrom: string | null;
  up: DirectionMetrics | null;
  down: DirectionMetrics | null;
  /** Modelos reentrenados con todos los datos, para predecir hoy. */
  final: { up: Logit; down: Logit } | null;
}

export interface Dataset {
  series: Map<string, Series>;
  statics: Map<string, CardStatic>;
  latestDay: number;
}

/** Carga el historial (acabado normal) de cartas de al menos `minCents`, hasta `maxCards`. */
export function loadDataset(db: Db, opts: { minCents: number; maxCards: number }): Dataset {
  const latest =
    (db.prepare('SELECT MAX(day) AS d FROM price_history').get() as { d: number | null }).d ?? 0;
  const keys = db
    .prepare(
      `SELECT ph.card_key AS key, k.card_id FROM price_history ph JOIN card_keys k ON k.key = ph.card_key
       WHERE ph.finish = 0 AND ph.day = ? AND COALESCE(ph.cardmarket_cents, ph.platform_avg_cents) >= ?
       ORDER BY ph.card_key`,
    )
    .all(latest, opts.minCents) as Array<{ key: number; card_id: string }>;
  const step = Math.max(1, Math.ceil(keys.length / opts.maxCards));
  const chosen = keys.filter((_, i) => i % step === 0);
  const hist = db.prepare(
    'SELECT day, COALESCE(cardmarket_cents, platform_avg_cents) AS p FROM price_history WHERE card_key = ? AND finish = 0 ORDER BY day',
  );
  const card = db.prepare('SELECT oracle_id, reserved FROM cards WHERE id = ?');
  const releases = db.prepare(
    'SELECT DISTINCT released_at FROM cards WHERE oracle_id = ? AND released_at IS NOT NULL',
  );
  const ranks = db.prepare(
    "SELECT date, value FROM usage_series WHERE oracle_id = ? AND source = 'scryfall' AND metric = 'edhrec_rank'",
  );
  const series = new Map<string, Series>();
  const statics = new Map<string, CardStatic>();
  for (const k of chosen) {
    const s = (hist.all(k.key) as Array<{ day: number; p: number | null }>)
      .filter((r) => r.p !== null)
      .map((r) => [r.day, r.p] as [number, number]);
    const c = card.get(k.card_id) as { oracle_id: string; reserved: number } | undefined;
    if (!c || s.length < 3) continue;
    series.set(k.card_id, s);
    statics.set(k.card_id, {
      reserved: c.reserved === 1,
      releaseDays: (releases.all(c.oracle_id) as Array<{ released_at: string }>).map((r) =>
        dayNumber(r.released_at),
      ),
      ranks: (ranks.all(c.oracle_id) as Array<{ date: string; value: number }>).map((r) => [
        dayNumber(r.date),
        r.value,
      ]),
    });
  }
  return { series, statics, latestDay: latest };
}

export function cardStatic(db: Db, cardId: string): { series: Series; info: CardStatic } | null {
  const c = db.prepare('SELECT oracle_id, reserved FROM cards WHERE id = ?').get(cardId) as
    | { oracle_id: string; reserved: number }
    | undefined;
  if (!c) return null;
  const s = (
    db
      .prepare(
        `SELECT ph.day, COALESCE(ph.cardmarket_cents, ph.platform_avg_cents) AS p FROM price_history ph
         JOIN card_keys k ON k.key = ph.card_key WHERE k.card_id = ? AND ph.finish = 0 ORDER BY ph.day`,
      )
      .all(cardId) as Array<{ day: number; p: number | null }>
  )
    .filter((r) => r.p !== null)
    .map((r) => [r.day, r.p] as [number, number]);
  return {
    series: s,
    info: {
      reserved: c.reserved === 1,
      releaseDays: (
        db
          .prepare(
            'SELECT DISTINCT released_at FROM cards WHERE oracle_id = ? AND released_at IS NOT NULL',
          )
          .all(c.oracle_id) as Array<{ released_at: string }>
      ).map((r) => dayNumber(r.released_at)),
      ranks: (
        db
          .prepare(
            "SELECT date, value FROM usage_series WHERE oracle_id = ? AND source = 'scryfall' AND metric = 'edhrec_rank'",
          )
          .all(c.oracle_id) as Array<{ date: string; value: number }>
      ).map((r) => [dayNumber(r.date), r.value]),
    },
  };
}

const MIN_TRAIN = 200;
const MIN_TEST = 50;

/**
 * Backtesting cronológico: muestras semanales; el 70 % más antiguo entrena y el resto evalúa. Se descartan
 * del entrenamiento las muestras cuya etiqueta cae dentro del periodo de prueba (sin fugas del futuro).
 */
export function backtest(data: Dataset, horizonWeeks: number, threshold: number): BacktestResult {
  const h = horizonWeeks * 7;
  const samples: Sample[] = [];
  for (const [cardId, s] of data.series) {
    const info = data.statics.get(cardId) as CardStatic;
    const first = (s[0] as [number, number])[0];
    for (let t = data.latestDay - h; t >= first + 30; t -= 7) {
      const x = featuresAt(s, info, t);
      const y = x && labelAt(s, t, h, threshold);
      if (x && y) samples.push({ t, x, ...y });
    }
  }
  samples.sort((a, b) => a.t - b.t);
  const empty: BacktestResult = {
    horizonWeeks,
    threshold,
    status: 'insufficient_data',
    message: '',
    trainSamples: 0,
    testSamples: 0,
    trainUntil: null,
    testFrom: null,
    up: null,
    down: null,
    final: null,
  };
  const days = [...new Set(samples.map((s) => s.t))];
  if (days.length < 3) {
    return {
      ...empty,
      message: `Hace falta más historial: para ${horizonWeeks} semanas se necesitan al menos ${30 + h + 14} días de precios guardados.`,
    };
  }
  const testFrom = days[Math.floor(days.length * 0.7)] as number;
  const test = samples.filter((s) => s.t >= testFrom);
  const train = samples.filter((s) => s.t + h < testFrom);
  if (train.length < MIN_TRAIN || test.length < MIN_TEST) {
    return {
      ...empty,
      trainSamples: train.length,
      testSamples: test.length,
      message: `Muestras insuficientes (${train.length} de entrenamiento y ${test.length} de prueba; mínimo ${MIN_TRAIN} y ${MIN_TEST}). Acumula más historial.`,
    };
  }
  const evalDir = (dir: 'up' | 'down'): DirectionMetrics => {
    const m = trainLogit(
      train.map((s) => s.x),
      train.map((s) => s[dir]),
    );
    const ps = test.map((s) => predictLogit(m, s.x));
    const ys = test.map((s) => s[dir]);
    const base = train.reduce<number>((s, x) => s + x[dir], 0) / train.length;
    const bm = brier(ps, ys);
    const bb = brier(
      ps.map(() => base),
      ys,
    );
    return {
      baseRateTrain: base,
      baseRateTest: ys.reduce<number>((s, y) => s + y, 0) / ys.length,
      brierModel: bm,
      brierBaseline: bb,
      auc: auc(ps, ys),
      betterThanBaseline: bm < bb,
    };
  };
  const up = evalDir('up');
  const down = evalDir('down');
  const iso = (d: number) => new Date(d * 86_400_000).toISOString().slice(0, 10);
  return {
    horizonWeeks,
    threshold,
    status: 'ok',
    message:
      up.betterThanBaseline || down.betterThanBaseline
        ? 'El modelo mejora a la línea base en al menos una dirección.'
        : 'El modelo NO mejora a la línea base ingenua: sus probabilidades no aportan sobre la frecuencia histórica.',
    trainSamples: train.length,
    testSamples: test.length,
    trainUntil: iso(testFrom - h - 1),
    testFrom: iso(testFrom),
    up,
    down,
    final: {
      up: trainLogit(
        samples.map((s) => s.x),
        samples.map((s) => s.up),
      ),
      down: trainLogit(
        samples.map((s) => s.x),
        samples.map((s) => s.down),
      ),
    },
  };
}
