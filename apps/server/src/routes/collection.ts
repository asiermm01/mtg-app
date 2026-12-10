import type { FastifyInstance } from 'fastify';
import {
  addItem,
  CollectionError,
  type CollectionFilters,
  computeTotals,
  deleteItem,
  type ItemInput,
  listCollection,
  updateItem,
} from '../collection/service.js';
import type { Db } from '../db/connection.js';

function toNumber(v: string | undefined): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export async function collectionRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;

  // Lista filtrada y totales de lo filtrado. `all` da los totales de toda la colección.
  app.get<{ Querystring: Record<string, string | undefined> }>('/api/collection', async (req) => {
    const q = req.query;
    const filters: CollectionFilters = {
      q: q.q,
      colors: q.colors,
      set: q.set,
      rarity: q.rarity,
      format: q.format,
      minCents: toNumber(q.minCents),
      maxCents: toNumber(q.maxCents),
      sort: q.sort as CollectionFilters['sort'],
      dir: q.dir as CollectionFilters['dir'],
    };
    const items = listCollection(db, filters);
    return { items, totals: computeTotals(items), all: computeTotals(listCollection(db)) };
  });

  app.post<{ Body: ItemInput }>('/api/collection', async (req, reply) => {
    try {
      const id = addItem(db, req.body);
      return reply.code(201).send({ id });
    } catch (err) {
      if (err instanceof CollectionError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });

  app.patch<{ Params: { id: string }; Body: Partial<ItemInput> }>(
    '/api/collection/:id',
    async (req, reply) => {
      try {
        const ok = updateItem(db, Number(req.params.id), req.body ?? {});
        return ok ? { ok } : reply.code(404).send({ error: 'Entrada no encontrada.' });
      } catch (err) {
        if (err instanceof CollectionError) return reply.code(400).send({ error: err.message });
        throw err;
      }
    },
  );

  // Nada se borra sin confirmación: la petición debe llevar ?confirm=true.
  app.delete<{ Params: { id: string }; Querystring: { confirm?: string } }>(
    '/api/collection/:id',
    async (req, reply) => {
      if (req.query.confirm !== 'true') {
        return reply.code(400).send({ error: 'Falta confirmar el borrado (confirm=true).' });
      }
      return deleteItem(db, Number(req.params.id))
        ? { ok: true }
        : reply.code(404).send({ error: 'Entrada no encontrada.' });
    },
  );
}
