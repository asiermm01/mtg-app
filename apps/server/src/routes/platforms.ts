import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/connection.js';
import {
  compareList,
  createList,
  deleteList,
  listPlatforms,
  listTradeLists,
  PlatformError,
  setListItem,
  updatePlatform,
} from '../platforms/service.js';

export async function platformRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;
  const fail = (
    reply: { code: (n: number) => { send: (b: unknown) => unknown } },
    err: unknown,
  ) => {
    if (err instanceof PlatformError) return reply.code(400).send({ error: err.message });
    throw err;
  };

  app.get('/api/platforms', async () => ({ platforms: listPlatforms(db) }));

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    '/api/platforms/:id',
    async (req, reply) => {
      try {
        return updatePlatform(db, req.params.id, req.body ?? {})
          ? { ok: true }
          : reply.code(404).send({ error: 'Plataforma no encontrada.' });
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.get('/api/trade-lists', async () => ({ lists: listTradeLists(db) }));

  app.post<{ Body: { name?: string } }>('/api/trade-lists', async (req, reply) => {
    try {
      return reply.code(201).send({ id: createList(db, req.body?.name ?? '') });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string }; Querystring: { confirm?: string } }>(
    '/api/trade-lists/:id',
    async (req, reply) => {
      if (req.query.confirm !== 'true')
        return reply.code(400).send({ error: 'Falta confirmar (confirm=true).' });
      return deleteList(db, Number(req.params.id))
        ? { ok: true }
        : reply.code(404).send({ error: 'Lista no encontrada.' });
    },
  );

  app.put<{
    Params: { id: string };
    Body: {
      cardId?: string;
      finish?: 'nonfoil' | 'foil' | 'etched';
      condition?: string;
      quantity?: number;
    };
  }>('/api/trade-lists/:id/items', async (req, reply) => {
    try {
      setListItem(db, Number(req.params.id), {
        cardId: req.body?.cardId ?? '',
        finish: req.body?.finish ?? 'nonfoil',
        condition: req.body?.condition,
        quantity: Number(req.body?.quantity ?? 1),
      });
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { all?: string } }>(
    '/api/trade-lists/:id/compare',
    async (req, reply) => {
      const r = compareList(db, Number(req.params.id), {
        includeImpractical: req.query.all === 'true',
      });
      return r ?? reply.code(404).send({ error: 'Lista no encontrada.' });
    },
  );
}
