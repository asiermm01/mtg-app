import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/connection.js';
import {
  forecastCard,
  latestRuns,
  predictionStats,
  resolvePredictions,
  runBacktests,
  SpeculationError,
  savePrediction,
} from '../speculation/service.js';

export async function speculationRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;
  const fail = (
    reply: { code: (n: number) => { send: (b: unknown) => unknown } },
    err: unknown,
  ) => {
    if (err instanceof SpeculationError) return reply.code(400).send({ error: err.message });
    throw err;
  };

  // Al abrir la sección se resuelven las predicciones vencidas (cálculo local).
  app.get('/api/speculation', async () => {
    const resolvedNow = resolvePredictions(db);
    const runs = latestRuns(db).map(({ final: _final, ...r }) => r);
    return { runs, predictions: predictionStats(db), resolvedNow };
  });

  // Backtesting bajo demanda: cálculo local, sin IA ni descargas.
  app.post<{ Body: { threshold?: number } }>('/api/speculation/backtest', async (req) => {
    const t = Number(req.body?.threshold);
    const runs = runBacktests(db, { threshold: t > 0 && t < 1 ? t : undefined }).map(
      ({ final: _final, ...r }) => r,
    );
    return { runs };
  });

  app.get<{ Params: { cardId: string } }>('/api/speculation/card/:cardId', async (req, reply) => {
    try {
      return forecastCard(db, req.params.cardId);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: { cardId?: string; horizonWeeks?: number; direction?: 'up' | 'down' } }>(
    '/api/speculation/predictions',
    async (req, reply) => {
      try {
        const id = savePrediction(db, {
          cardId: req.body?.cardId ?? '',
          horizonWeeks: Number(req.body?.horizonWeeks),
          direction: req.body?.direction === 'down' ? 'down' : 'up',
        });
        return reply.code(201).send({ id });
      } catch (err) {
        return fail(reply, err);
      }
    },
  );
}
