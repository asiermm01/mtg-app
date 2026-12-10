import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';
import { getCardPrices, getPriceStatus, unpricedReport } from '../prices/query.js';
import { isPriceSyncRunning, lastPriceSyncError, syncPrices } from '../prices/sync.js';

export async function priceRoutes(
  app: FastifyInstance,
  opts: { db: Db; config: AppConfig },
): Promise<void> {
  const { db, config } = opts;

  app.get<{ Params: { id: string }; Querystring: { days?: string } }>(
    '/api/cards/:id/prices',
    async (req, reply) => {
      const exists = db.prepare('SELECT 1 FROM cards WHERE id = ?').get(req.params.id);
      if (!exists) return reply.code(404).send({ error: 'Carta no encontrada' });
      const days = Math.min(Math.max(Number(req.query.days ?? 180) || 180, 1), 3650);
      return getCardPrices(db, req.params.id, days);
    },
  );

  app.get('/api/prices/status', async () => ({
    running: isPriceSyncRunning(),
    lastError: lastPriceSyncError(),
    ...getPriceStatus(db),
  }));

  app.get('/api/prices/unpriced', async () => unpricedReport(db));

  // Lanza la sincronización en segundo plano; el resultado aparece en /api/prices/status.
  app.post<{ Querystring: { force?: string; backfill?: string } }>(
    '/api/prices/sync',
    async (req, reply) => {
      if (isPriceSyncRunning()) {
        return reply.code(409).send({ error: 'Ya hay una sincronización de precios en curso' });
      }
      syncPrices({
        db,
        dataDir: config.dataDir,
        force: req.query.force === 'true',
        backfill: req.query.backfill === 'true',
        log: (m) => app.log.info(m),
      }).catch((err) => app.log.error(err, 'Error al sincronizar precios'));
      return reply.code(202).send({ started: true });
    },
  );
}
