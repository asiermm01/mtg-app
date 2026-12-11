import { DEFAULT_SETTINGS } from '@mtg/shared';
import type { Db } from '../db/connection.js';
import { readSetting } from '../prices/store.js';

// Control de gasto en IA (decisión D3): solo por orden directa, coste estimado antes de llamar,
// modelo más ligero por defecto y límite mensual que bloquea las llamadas al alcanzarlo.

/** Precios en USD por millón de tokens (fuente: página de precios de la API de Claude, octubre de 2026). */
export const MODEL_PRICING: Record<
  string,
  { input: number; output: number; longInput?: number; longOutput?: number }
> = {
  // Haiku 5.5 cobra más si el prompt supera 100.000 tokens.
  'claude-haiku-5-5': { input: 0.1, output: 0.5, longInput: 0.5, longOutput: 2.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
};

/** Tipo de cambio de respaldo si aún no hay datos del BCE. */
const FALLBACK_USD_PER_EUR = 1.08;

export function costMicroUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = MODEL_PRICING[model] ?? MODEL_PRICING['claude-sonnet-5-5'];
  if (!p) return 0;
  const long = inputTokens > 100_000 && p.longInput !== undefined;
  const inRate = long ? (p.longInput as number) : p.input;
  const outRate = long ? (p.longOutput ?? p.output) : p.output;
  // USD por millón de tokens × tokens = micro-USD.
  return Math.round(inputTokens * inRate + outputTokens * outRate);
}

export function usdPerEur(db: Db): number {
  const row = db
    .prepare(
      "SELECT rate FROM fx_rates WHERE base = 'EUR' AND quote = 'USD' ORDER BY date DESC LIMIT 1",
    )
    .get() as { rate: number } | undefined;
  return row?.rate ?? FALLBACK_USD_PER_EUR;
}

/** Micro-USD a céntimos de euro (redondeo hacia arriba: mejor sobrestimar el gasto). */
export function microUsdToEurCents(micro: number, rate: number): number {
  return Math.ceil(micro / 10_000 / rate);
}

export interface Budget {
  model: string;
  limitCents: number;
  spentCents: number;
  remainingCents: number;
  configured: boolean;
}

export function getBudget(db: Db, configured: boolean, now = new Date()): Budget {
  const month = now.toISOString().slice(0, 7);
  const spentMicro = (
    db
      .prepare(
        'SELECT COALESCE(SUM(cost_micro_usd), 0) AS s FROM ai_usage WHERE substr(created_at, 1, 7) = ?',
      )
      .get(month) as { s: number }
  ).s;
  const limitCents = readSetting(db, 'aiMonthlyLimitCents', DEFAULT_SETTINGS.aiMonthlyLimitCents);
  const spentCents = microUsdToEurCents(spentMicro, usdPerEur(db));
  return {
    model: readSetting(db, 'aiDefaultModel', DEFAULT_SETTINGS.aiDefaultModel),
    limitCents,
    spentCents,
    remainingCents: Math.max(0, limitCents - spentCents),
    configured,
  };
}

export class BudgetError extends Error {}

/** Lanza un error si la llamada estimada superaría el límite mensual. */
export function assertWithinBudget(budget: Budget, estimatedCents: number): void {
  if (!budget.configured)
    throw new BudgetError('Falta ANTHROPIC_API_KEY en el archivo .env del servidor.');
  if (budget.spentCents + estimatedCents > budget.limitCents) {
    throw new BudgetError(
      `Límite mensual de IA alcanzado: llevas ${(budget.spentCents / 100).toFixed(2)} € de ${(budget.limitCents / 100).toFixed(2)} €.`,
    );
  }
}

export function recordUsage(
  db: Db,
  feature: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
): { id: number; costMicroUsd: number } {
  const cost = costMicroUsd(model, inputTokens, outputTokens);
  const res = db
    .prepare(
      `INSERT INTO ai_usage (created_at, feature, model, input_tokens, output_tokens, cost_micro_usd)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(new Date().toISOString(), feature, model, inputTokens, outputTokens, cost);
  return { id: Number(res.lastInsertRowid), costMicroUsd: cost };
}
