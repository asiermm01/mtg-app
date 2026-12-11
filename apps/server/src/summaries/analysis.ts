import { runToolLoop, type ToolDef } from '../ai/anthropic.js';
import {
  assertWithinBudget,
  type Budget,
  costMicroUsd,
  microUsdToEurCents,
  recordUsage,
  usdPerEur,
} from '../ai/budget.js';
import type { Db } from '../db/connection.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';
import { findUnverifiedNumbers, getSummary, type Narrative, type Summary } from './service.js';

// Análisis redactado por IA de un resumen (APP-13). Solo por orden directa, con coste previo (D3).
// La IA solo ve las cifras del resumen; cada recomendación se guarda en predictions para medir su acierto.

const ESTIMATE = { inputTokens: 6_000, outputTokens: 1_500 };

export function estimateAnalysisCents(db: Db, model: string): number {
  return microUsdToEurCents(
    costMicroUsd(model, ESTIMATE.inputTokens, ESTIMATE.outputTokens),
    usdPerEur(db),
  );
}

const SYSTEM = `Eres un analista del mercado de cartas de Magic: The Gathering. Redactas el análisis de un resumen periódico.
Reglas:
- Usa solo las cifras del JSON que te doy. No calcules cifras nuevas ni inventes datos; cita las cifras tal cual (importes en euros con dos decimales, porcentajes con un decimal).
- Si faltan datos (por ejemplo, poco historial), dilo.
- Las recomendaciones son a largo plazo, solo de cartas que aparezcan en los datos (usa su cardId), y cada una lleva motivo, horizonte en semanas (2, 6, 12 o 26), riesgos (como reimpresión o prohibición) y fiabilidad (confirmado, probable o posible). Prefiere pocas y prudentes; ninguna si los datos no lo justifican.
- No es asesoramiento financiero: no prometas resultados.
- Español, frases cortas, como mucho 250 palabras. Entrega todo con la herramienta submit_analysis.`;

const TOOLS: ToolDef[] = [
  {
    name: 'submit_analysis',
    description: 'Entrega el análisis.',
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        recommendations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              cardId: { type: 'string' },
              action: { type: 'string', enum: ['comprar', 'vender', 'mantener'] },
              reason: { type: 'string' },
              horizonWeeks: { type: 'integer', enum: [2, 6, 12, 26] },
              risks: { type: 'array', items: { type: 'string' } },
              reliability: { type: 'string', enum: ['confirmado', 'probable', 'posible'] },
            },
            required: ['cardId', 'action', 'reason', 'horizonWeeks', 'risks', 'reliability'],
          },
        },
      },
      required: ['text', 'recommendations'],
    },
  },
];

const DIRECTION = { comprar: 'up', vender: 'down', mantener: 'flat' } as const;

export async function analyzeSummary(
  db: Db,
  opts: { id: number; apiKey: string | undefined; budget: Budget; fetchImpl?: typeof fetch },
): Promise<Summary> {
  const summary = getSummary(db, opts.id);
  if (!summary) throw new Error('Resumen no encontrado.');
  assertWithinBudget(opts.budget, estimateAnalysisCents(db, opts.budget.model));

  const loop = await runToolLoop({
    apiKey: opts.apiKey as string,
    model: opts.budget.model,
    system: SYSTEM,
    prompt: `Resumen ${summary.period} del ${summary.periodStart} al ${summary.periodEnd}. Datos:\n${JSON.stringify(summary.data)}`,
    tools: TOOLS,
    finalTool: 'submit_analysis',
    execute: () => ({ error: 'Sin herramientas' }),
    maxRounds: 1,
    maxTokens: 2000,
    fetchImpl: opts.fetchImpl,
  });
  const usage = recordUsage(db, 'summary', opts.budget.model, loop.inputTokens, loop.outputTokens);
  const input = loop.final?.input ?? {};
  const text = typeof input.text === 'string' ? input.text.trim() : loop.text.trim();

  // Solo cartas presentes en los datos; el resto se descarta.
  const known = new Map<string, { name: string; finish: string }>();
  for (const list of [
    summary.data.market.up,
    summary.data.market.down,
    summary.data.collection.up,
    summary.data.collection.down,
  ]) {
    for (const m of list) known.set(m.cardId, { name: m.name, finish: m.finish });
  }
  const price = currentPriceGetter(db);
  const insert = db.prepare(
    `INSERT INTO predictions (created_at, origin, origin_ref, card_id, finish, horizon_weeks, direction,
       threshold_pct_bp, probability, reliability, rationale, price_at_creation_cents, due_at)
     VALUES (?, 'summary', ?, ?, ?, ?, ?, 1000, NULL, ?, ?, ?, ?)`,
  );
  const now = new Date();
  const raw = Array.isArray(input.recommendations)
    ? (input.recommendations as Array<Record<string, unknown>>)
    : [];
  const recommendations: Narrative['recommendations'] = [];
  db.transaction(() => {
    for (const r of raw) {
      const card = known.get(String(r.cardId));
      const action = r.action as keyof typeof DIRECTION;
      if (!card || !(action in DIRECTION)) continue;
      const horizon = [2, 6, 12, 26].includes(Number(r.horizonWeeks)) ? Number(r.horizonWeeks) : 12;
      const reliability = (['confirmado', 'probable', 'posible'] as const).includes(
        r.reliability as 'posible',
      )
        ? (r.reliability as 'confirmado' | 'probable' | 'posible')
        : 'posible';
      const risks = Array.isArray(r.risks) ? r.risks.map(String) : [];
      const reason = String(r.reason ?? '');
      const p = refPrice(price(String(r.cardId), card.finish as 'nonfoil'));
      let predictionId: number | null = null;
      if (p !== null) {
        predictionId = Number(
          insert.run(
            now.toISOString(),
            summary.id,
            String(r.cardId),
            card.finish,
            horizon,
            DIRECTION[action],
            reliability,
            JSON.stringify({ reason, risks }),
            p,
            new Date(now.getTime() + horizon * 7 * 86_400_000).toISOString(),
          ).lastInsertRowid,
        );
      }
      recommendations.push({
        cardId: String(r.cardId),
        name: card.name,
        action,
        reason,
        horizonWeeks: horizon,
        risks,
        reliability,
        predictionId,
      });
    }
  })();

  const narrative: Narrative = {
    text,
    recommendations,
    unverifiedNumbers: findUnverifiedNumbers(
      `${text} ${recommendations.map((r) => `${r.reason} ${r.risks.join(' ')}`).join(' ')}`,
      summary.data,
    ),
    costCents: microUsdToEurCents(usage.costMicroUsd, usdPerEur(db)),
  };
  db.prepare('UPDATE summaries SET narrative = ?, ai_usage_id = ? WHERE id = ?').run(
    JSON.stringify(narrative),
    usage.id,
    summary.id,
  );
  return getSummary(db, summary.id) as Summary;
}
