import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/connection.js';
import { withAnomalies } from '../movers/anomaly.js';
import { findMovers, WINDOWS, type WindowDays } from '../movers/service.js';

export async function moverRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;
  app.get<{ Querystring: { window?: string; scope?: string; minCents?: string; limit?: string } }>(
    '/api/movers',
    async (req) => {
      const w = Number(req.query.window);
      const min = Number(req.query.minCents);
      const limit = Number(req.query.limit);
      const result = findMovers(db, {
        windowDays: (WINDOWS as readonly number[]).includes(w) ? (w as WindowDays) : 7,
        scope: req.query.scope === 'collection' ? 'collection' : 'market',
        minCents: Number.isFinite(min) && min >= 0 ? min : 200,
        limit: Number.isInteger(limit) && limit > 0 && limit <= 200 ? limit : 50,
      });
      // Las bajadas se devuelven igual: el aviso solo existe para subidas.
      return { ...result, up: withAnomalies(db, result.up) };
    },
  );
}
