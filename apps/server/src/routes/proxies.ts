import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/connection.js';
import {
  addProxy,
  deleteProxy,
  importDeckList,
  listProxies,
  markPurchased,
  ProxyError,
  type ProxyInput,
  previewDeckList,
  proxyTotals,
  updateProxy,
} from '../proxies/service.js';

function handle(reply: { code: (n: number) => { send: (b: unknown) => unknown } }, err: unknown) {
  if (err instanceof ProxyError) return reply.code(400).send({ error: err.message });
  throw err;
}

export async function proxyRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;

  app.get<{ Querystring: { sort?: string; purchased?: string } }>('/api/proxies', async (req) => {
    const sort = ['priority', 'saving', 'name', 'price'].includes(req.query.sort ?? '')
      ? (req.query.sort as 'priority' | 'saving' | 'name' | 'price')
      : 'priority';
    const items = listProxies(db, { sort, includePurchased: req.query.purchased === 'true' });
    return { items, totals: proxyTotals(items.filter((i) => !i.purchasedAt)) };
  });

  app.post<{ Body: ProxyInput }>('/api/proxies', async (req, reply) => {
    try {
      return reply.code(201).send({ id: addProxy(db, req.body) });
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.patch<{ Params: { id: string }; Body: Partial<ProxyInput> }>(
    '/api/proxies/:id',
    async (req, reply) => {
      try {
        return updateProxy(db, Number(req.params.id), req.body ?? {})
          ? { ok: true }
          : reply.code(404).send({ error: 'Proxy no encontrado.' });
      } catch (err) {
        return handle(reply, err);
      }
    },
  );

  app.delete<{ Params: { id: string }; Querystring: { confirm?: string } }>(
    '/api/proxies/:id',
    async (req, reply) => {
      if (req.query.confirm !== 'true')
        return reply.code(400).send({ error: 'Falta confirmar (confirm=true).' });
      return deleteProxy(db, Number(req.params.id))
        ? { ok: true }
        : reply.code(404).send({ error: 'Proxy no encontrado.' });
    },
  );

  app.post<{
    Params: { id: string };
    Body: {
      cardId?: string;
      finish?: 'nonfoil' | 'foil' | 'etched';
      purchasePriceCents?: number | null;
      condition?: string;
      language?: string;
    };
  }>('/api/proxies/:id/purchased', async (req, reply) => {
    try {
      return { collectionItemId: markPurchased(db, Number(req.params.id), req.body ?? {}) };
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Body: { text?: string } }>('/api/proxies/import/preview', async (req) => ({
    lines: previewDeckList(db, req.body?.text ?? ''),
  }));

  app.post<{ Body: { text?: string; deckName?: string; priority?: 1 | 2 | 3 } }>(
    '/api/proxies/import',
    async (req) =>
      importDeckList(db, req.body?.text ?? '', {
        deckName: req.body?.deckName,
        priority: req.body?.priority,
      }),
  );
}
