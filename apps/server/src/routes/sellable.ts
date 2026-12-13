import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Db } from '../db/connection.js';
import {
  cancelListing,
  createListing,
  type ListingItemInput,
  type LotGrouping,
  listListings,
  markSold,
  resetChoice,
  SellableError,
  saveChoice,
  sellableOverview,
  strongCsv,
} from '../sellable/service.js';

// Realidad › Cartas vendibles (APP-24). Cálculo local, sin descargas ni IA.
const GROUPINGS: LotGrouping[] = ['color', 'type', 'set', 'commander'];

function guard(reply: FastifyReply, fn: () => unknown) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof SellableError) return reply.code(400).send({ error: err.message });
    throw err;
  }
}

export async function sellableRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;

  app.get<{ Querystring: { grouping?: string } }>('/api/sellable', async (req) => {
    const g = GROUPINGS.includes(req.query.grouping as LotGrouping)
      ? (req.query.grouping as LotGrouping)
      : 'color';
    return sellableOverview(db, { grouping: g });
  });

  app.get('/api/sellable/strong.csv', async (_req, reply) => {
    const csv = strongCsv(sellableOverview(db).strong);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="ventas-fuertes.csv"')
      .send(csv);
  });

  app.put<{
    Params: { oracleId: string };
    Body: { noSell?: boolean; kept?: Record<string, number> };
  }>('/api/sellable/choices/:oracleId', async (req, reply) =>
    guard(reply, () => {
      saveChoice(db, req.params.oracleId, req.body ?? {});
      return { ok: true };
    }),
  );

  app.delete<{ Params: { oracleId: string } }>(
    '/api/sellable/choices/:oracleId',
    async (req, reply) =>
      resetChoice(db, req.params.oracleId)
        ? { ok: true }
        : reply.code(404).send({ error: 'Sin elección guardada.' }),
  );

  app.get('/api/sales', async () => ({ listings: listListings(db) }));

  app.post<{
    Body: {
      kind: 'single' | 'lot';
      title: string;
      platformId?: string | null;
      askCents?: number | null;
      items: ListingItemInput[];
    };
  }>('/api/sales', async (req, reply) =>
    guard(reply, () => {
      const b = req.body;
      if (!b || (b.kind !== 'single' && b.kind !== 'lot') || !Array.isArray(b.items))
        throw new SellableError('Datos de la publicación no válidos.');
      return reply.code(201).send({ id: createListing(db, b) });
    }),
  );

  app.post<{ Params: { id: string }; Body: { soldCents: number; confirm?: boolean } }>(
    '/api/sales/:id/sold',
    async (req, reply) =>
      guard(reply, () =>
        markSold(db, Number(req.params.id), {
          soldCents: req.body?.soldCents,
          confirm: req.body?.confirm === true,
        }),
      ),
  );

  app.post<{ Params: { id: string } }>('/api/sales/:id/cancel', async (req, reply) =>
    cancelListing(db, Number(req.params.id))
      ? { ok: true }
      : reply.code(404).send({ error: 'No está activa.' }),
  );
}
