import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/connection.js';
import {
  archetypeTrends,
  cardUsageSeries,
  importArchetypeShares,
  importCardUsage,
  risingCommanderCards,
  UsageImportError,
} from '../usage/service.js';

export async function usageRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;

  app.get<{ Querystring: { days?: string; maxRank?: string } }>(
    '/api/usage/rising',
    async (req) => {
      const days = Number(req.query.days);
      const maxRank = Number(req.query.maxRank);
      return risingCommanderCards(db, {
        days: [7, 30, 180].includes(days) ? days : 30,
        maxRank: Number.isInteger(maxRank) && maxRank > 0 ? maxRank : 5000,
        limit: 50,
      });
    },
  );

  app.get<{ Querystring: { format?: string } }>('/api/usage/archetypes', async (req) => ({
    archetypes: archetypeTrends(db, req.query.format || undefined),
  }));

  app.get<{ Params: { oracleId: string } }>('/api/usage/card/:oracleId', async (req) => ({
    series: cardUsageSeries(db, req.params.oracleId),
  }));

  app.post<{
    Body: {
      kind?: 'archetypes' | 'cards';
      text?: string;
      format?: string;
      date?: string;
      source?: string;
    };
  }>('/api/usage/import', async (req, reply) => {
    const b = req.body ?? {};
    try {
      const fn = b.kind === 'cards' ? importCardUsage : importArchetypeShares;
      return fn(db, b.text ?? '', { format: b.format ?? '', date: b.date ?? '', source: b.source });
    } catch (err) {
      if (err instanceof UsageImportError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });
}
