import type { FastifyInstance } from 'fastify';
import { BudgetError, getBudget } from '../ai/budget.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';
import { analyzeSummary, estimateAnalysisCents } from '../summaries/analysis.js';
import {
  createSummary,
  ensurePeriodicSummaries,
  getSummary,
  listSummaries,
  type Period,
} from '../summaries/service.js';

export async function summaryRoutes(
  app: FastifyInstance,
  opts: { db: Db; config: AppConfig; fetchImpl?: typeof fetch },
): Promise<void> {
  const { db, config } = opts;

  // Al abrir la sección se generan solas las cifras semanales y mensuales que falten (sin IA).
  app.get('/api/summaries', async () => {
    ensurePeriodicSummaries(db);
    return { summaries: listSummaries(db) };
  });

  app.post<{ Body: { period?: Period } }>('/api/summaries', async (req, reply) => {
    const period = (['week', 'month', 'half_year'] as const).includes(req.body?.period as Period)
      ? (req.body?.period as Period)
      : 'week';
    return reply.code(201).send({ summary: createSummary(db, period) });
  });

  app.get<{ Params: { id: string } }>('/api/summaries/:id', async (req, reply) => {
    const s = getSummary(db, Number(req.params.id));
    if (!s) return reply.code(404).send({ error: 'Resumen no encontrado.' });
    const budget = getBudget(db, Boolean(config.anthropicApiKey));
    return {
      summary: s,
      analysisEstimate: { ...budget, estimatedCents: estimateAnalysisCents(db, budget.model) },
    };
  });

  app.post<{ Params: { id: string }; Body: { confirm?: boolean } }>(
    '/api/summaries/:id/analysis',
    async (req, reply) => {
      if (req.body?.confirm !== true)
        return reply
          .code(400)
          .send({ error: 'Confirma el coste estimado antes de pedir el análisis.' });
      try {
        const summary = await analyzeSummary(db, {
          id: Number(req.params.id),
          apiKey: config.anthropicApiKey,
          budget: getBudget(db, Boolean(config.anthropicApiKey)),
          fetchImpl: opts.fetchImpl,
        });
        return { summary };
      } catch (err) {
        if (err instanceof BudgetError) return reply.code(402).send({ error: err.message });
        return reply.code(502).send({ error: (err as Error).message });
      }
    },
  );
}
