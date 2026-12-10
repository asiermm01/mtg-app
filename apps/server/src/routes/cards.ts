import type { FastifyInstance } from 'fastify';
import { getCard, getCardBySetNumber, getPrintings, searchCardNames } from '../catalog/search.js';
import {
  getCatalogStatus,
  isCatalogSyncRunning,
  recordCatalogResult,
  syncCatalog,
} from '../catalog/sync.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';

export async function cardRoutes(
  app: FastifyInstance,
  opts: { db: Db; config: AppConfig },
): Promise<void> {
  const { db, config } = opts;

  app.get<{ Querystring: { q?: string; limit?: string } }>('/api/cards/search', async (req) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 10) || 10, 1), 50);
    return { results: searchCardNames(db, req.query.q ?? '', limit) };
  });

  app.get<{ Params: { id: string } }>('/api/cards/:id', async (req, reply) => {
    const card = getCard(db, req.params.id);
    if (!card) return reply.code(404).send({ error: 'Carta no encontrada' });
    return card;
  });

  app.get<{ Params: { set: string; number: string }; Querystring: { lang?: string } }>(
    '/api/cards/by-number/:set/:number',
    async (req, reply) => {
      const card = getCardBySetNumber(db, req.params.set, req.params.number, req.query.lang);
      if (!card) return reply.code(404).send({ error: 'Carta no encontrada' });
      return card;
    },
  );

  app.get<{ Params: { oracleId: string } }>(
    '/api/cards/oracle/:oracleId/printings',
    async (req) => {
      return { printings: getPrintings(db, req.params.oracleId) };
    },
  );

  app.get('/api/catalog/status', async () => getCatalogStatus(db));

  // Lanza la sincronización en segundo plano; su estado se consulta en /api/catalog/status.
  app.post<{ Querystring: { force?: string } }>('/api/catalog/sync', async (req, reply) => {
    if (isCatalogSyncRunning()) {
      return reply.code(409).send({ error: 'Ya hay una sincronización en curso' });
    }
    syncCatalog({ db, dataDir: config.dataDir, force: req.query.force === 'true' })
      .then(recordCatalogResult)
      .catch((err) => {
        recordCatalogResult(err as Error);
        app.log.error(err, 'Error al sincronizar el catálogo');
      });
    return reply.code(202).send({ started: true });
  });
}
