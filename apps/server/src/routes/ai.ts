import type { FastifyInstance } from 'fastify';
import { BudgetError, getBudget } from '../ai/budget.js';
import { estimateExplanationCents, explainMove, listExplanations } from '../ai/explain.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';

type Finish = 'nonfoil' | 'foil' | 'etched';
const finishOf = (v: unknown): Finish => (v === 'foil' || v === 'etched' ? v : 'nonfoil');

export async function aiRoutes(
  app: FastifyInstance,
  opts: { db: Db; config: AppConfig; fetchImpl?: typeof fetch },
): Promise<void> {
  const { db, config } = opts;
  const budget = () => getBudget(db, Boolean(config.anthropicApiKey));

  app.get('/api/ai/budget', async () => budget());

  // Coste estimado antes de pedir nada (D3).
  app.get('/api/explanations/estimate', async () => {
    const b = budget();
    return { ...b, estimatedCents: estimateExplanationCents(db, b.model) };
  });

  app.get<{ Querystring: { cardId?: string; finish?: string } }>(
    '/api/explanations',
    async (req) => ({
      explanations: req.query.cardId
        ? listExplanations(db, req.query.cardId, finishOf(req.query.finish))
        : [],
    }),
  );

  // Solo por orden directa: la petición debe llevar confirm=true tras ver el coste estimado.
  app.post<{
    Body: {
      cardId?: string;
      finish?: string;
      windowDays?: number;
      changeBasisPoints?: number;
      confirm?: boolean;
    };
  }>('/api/explanations', async (req, reply) => {
    const b = req.body ?? {};
    if (b.confirm !== true)
      return reply
        .code(400)
        .send({ error: 'Confirma el coste estimado antes de pedir la explicación.' });
    if (!b.cardId) return reply.code(400).send({ error: 'Falta la carta.' });
    try {
      const explanation = await explainMove(db, {
        apiKey: config.anthropicApiKey,
        budget: budget(),
        cardId: b.cardId,
        finish: finishOf(b.finish),
        windowDays: Number(b.windowDays) || 7,
        changeBasisPoints: Math.round(Number(b.changeBasisPoints) || 0),
        fetchImpl: opts.fetchImpl,
      });
      return reply.code(201).send({ explanation });
    } catch (err) {
      if (err instanceof BudgetError) return reply.code(402).send({ error: err.message });
      return reply.code(502).send({ error: (err as Error).message });
    }
  });
}
