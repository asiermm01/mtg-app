// Modelo de valor de una caja de sobres (APP-22). Funciones puras: no tocan la base de datos.
// Estructura de MTGJSON (BoosterConfig): una caja tiene N sobres; cada sobre es una de varias
// configuraciones con peso; cada configuración saca un número de cartas de varias hojas; cada hoja
// elige cartas según su peso. Una hoja «fija» incluye siempre todas sus cartas (el peso es la cantidad).

export interface SheetCard {
  key: string; // identificador (card_id o uuid de MTGJSON)
  weight: number;
  valueCents: number;
}

export interface Sheet {
  foil: boolean;
  allowDuplicates: boolean;
  fixed: boolean;
  cards: SheetCard[];
}

export interface PackConfig {
  contents: Record<string, number>;
  weight: number;
}

export interface BoosterModel {
  packs: PackConfig[];
  sheets: Record<string, Sheet>;
}

const sumW = (cards: Array<{ weight: number }>) => cards.reduce((s, c) => s + c.weight, 0);

/** Valor esperado de sacar una carta de la hoja (o del bloque entero si es fija). */
export function sheetExpectedValue(sheet: Sheet): number {
  if (sheet.fixed) return sheet.cards.reduce((s, c) => s + c.weight * c.valueCents, 0);
  const total = sumW(sheet.cards);
  if (total === 0) return 0;
  return sheet.cards.reduce((s, c) => s + c.weight * c.valueCents, 0) / total;
}

/** Valor esperado de un sobre: Σ configuraciones (peso) × Σ hojas (cartas × valor esperado de la hoja). */
export function packExpectedValue(model: BoosterModel): number {
  const total = sumW(model.packs);
  if (total === 0) return 0;
  const evSheet = new Map(Object.entries(model.sheets).map(([k, s]) => [k, sheetExpectedValue(s)]));
  return model.packs.reduce((s, p) => {
    const ev = Object.entries(p.contents).reduce(
      (a, [sheet, n]) => a + n * (evSheet.get(sheet) ?? 0),
      0,
    );
    return s + (p.weight / total) * ev;
  }, 0);
}

/** Cartas esperadas de cada clave por sobre (para ver qué cartas aportan más valor). */
export function expectedCountsPerPack(model: BoosterModel): Map<string, number> {
  const out = new Map<string, number>();
  const total = sumW(model.packs);
  if (total === 0) return out;
  for (const p of model.packs) {
    for (const [name, n] of Object.entries(p.contents)) {
      const sheet = model.sheets[name];
      if (!sheet) continue;
      const sw = sheet.fixed ? 1 : sumW(sheet.cards);
      for (const c of sheet.cards) {
        const per = sheet.fixed ? c.weight : c.weight / sw;
        out.set(c.key, (out.get(c.key) ?? 0) + (p.weight / total) * n * per);
      }
    }
  }
  return out;
}

/** Generador pseudoaleatorio con semilla (mulberry32): mismos resultados con la misma semilla. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface PreparedSheet {
  fixed: boolean;
  fixedValue: number;
  allowDuplicates: boolean;
  cumulative: Float64Array;
  values: Float64Array;
  total: number;
}

function prepare(sheet: Sheet): PreparedSheet {
  const cumulative = new Float64Array(sheet.cards.length);
  const values = new Float64Array(sheet.cards.length);
  let acc = 0;
  sheet.cards.forEach((c, i) => {
    acc += c.weight;
    cumulative[i] = acc;
    values[i] = c.valueCents;
  });
  return {
    fixed: sheet.fixed,
    fixedValue: sheet.fixed ? sheetExpectedValue(sheet) : 0,
    allowDuplicates: sheet.allowDuplicates,
    cumulative,
    values,
    total: acc,
  };
}

function pick(cumulative: Float64Array, total: number, r: number): number {
  const x = r * total;
  let lo = 0;
  let hi = cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((cumulative[mid] as number) > x) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export interface SimulationResult {
  boxes: number;
  meanCents: number;
  p10Cents: number;
  medianCents: number;
  p90Cents: number;
  minCents: number;
  maxCents: number;
  /** Probabilidad de que el valor neto de la caja supere su precio (si se da). */
  pProfit: number | null;
  ms: number;
}

/**
 * Monte Carlo: abre `boxes` cajas de `packsPerBox` sobres. Dentro de un sobre, una hoja sin duplicados
 * no repite carta (se vuelve a sacar), como en las hojas de impresión reales.
 */
export function simulateBoxes(
  model: BoosterModel,
  opts: { packsPerBox: number; boxes: number; seed: number; boxPriceCents?: number | null },
): SimulationResult {
  const t0 = Date.now();
  const rnd = seededRandom(opts.seed);
  const sheets = new Map(Object.entries(model.sheets).map(([k, s]) => [k, prepare(s)]));
  const packs = model.packs.map((p) => ({
    weight: p.weight,
    contents: Object.entries(p.contents)
      .map(([k, n]) => [sheets.get(k), n] as const)
      .filter((x): x is readonly [PreparedSheet, number] => x[0] !== undefined),
  }));
  const packCum = new Float64Array(packs.length);
  let pw = 0;
  packs.forEach((p, i) => {
    pw += p.weight;
    packCum[i] = pw;
  });
  const totals = new Float64Array(opts.boxes);
  const seen = new Set<number>();
  for (let b = 0; b < opts.boxes; b++) {
    let box = 0;
    for (let k = 0; k < opts.packsPerBox; k++) {
      const pack = packs[pick(packCum, pw, rnd())];
      if (!pack) continue;
      for (const [s, n] of pack.contents) {
        if (s.fixed) {
          box += s.fixedValue * n;
          continue;
        }
        if (s.total === 0) continue;
        const dedupe = !s.allowDuplicates && n > 1 && s.cumulative.length > n;
        if (dedupe) seen.clear();
        for (let j = 0; j < n; j++) {
          let idx = pick(s.cumulative, s.total, rnd());
          if (dedupe) {
            for (let tries = 0; seen.has(idx) && tries < 20; tries++)
              idx = pick(s.cumulative, s.total, rnd());
            seen.add(idx);
          }
          box += s.values[idx] as number;
        }
      }
    }
    totals[b] = box;
  }
  const sorted = Array.from(totals).sort((a, b) => a - b);
  const q = (p: number) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0);
  const mean = sorted.reduce((s, v) => s + v, 0) / Math.max(1, sorted.length);
  const price = opts.boxPriceCents ?? null;
  return {
    boxes: opts.boxes,
    meanCents: Math.round(mean),
    p10Cents: q(0.1),
    medianCents: q(0.5),
    p90Cents: q(0.9),
    minCents: Math.round(sorted[0] ?? 0),
    maxCents: Math.round(sorted.at(-1) ?? 0),
    pProfit:
      price === null ? null : sorted.filter((v) => v > price).length / Math.max(1, sorted.length),
    ms: Date.now() - t0,
  };
}
