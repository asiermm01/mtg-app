import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/connection.js';
import {
  AlertError,
  type AlertKind,
  type AlertTarget,
  createAlert,
  deleteAlert,
  evaluateAlerts,
} from '../favorites/alerts.js';
import {
  addFavorite,
  FavoriteError,
  isFavorite,
  listFavorites,
  removeFavorite,
  updateFavoriteNote,
} from '../favorites/service.js';

type Finish = 'nonfoil' | 'foil' | 'etched';
const finishOf = (v: unknown): Finish => (v === 'foil' || v === 'etched' ? v : 'nonfoil');

export async function favoriteRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;

  app.get('/api/favorites', async () => ({ favorites: listFavorites(db) }));

  app.get<{ Params: { cardId: string } }>('/api/favorites/card/:cardId', async (req) => ({
    finishes: isFavorite(db, req.params.cardId),
  }));

  app.post<{ Body: { cardId?: string; finish?: string; note?: string } }>(
    '/api/favorites',
    async (req, reply) => {
      try {
        addFavorite(
          db,
          req.body?.cardId ?? '',
          finishOf(req.body?.finish),
          req.body?.note?.trim() || null,
        );
        return reply.code(201).send({ ok: true });
      } catch (err) {
        if (err instanceof FavoriteError) return reply.code(400).send({ error: err.message });
        throw err;
      }
    },
  );

  app.patch<{ Params: { cardId: string; finish: string }; Body: { note?: string | null } }>(
    '/api/favorites/:cardId/:finish',
    async (req, reply) =>
      updateFavoriteNote(
        db,
        req.params.cardId,
        finishOf(req.params.finish),
        req.body?.note?.trim() || null,
      )
        ? { ok: true }
        : reply.code(404).send({ error: 'Favorito no encontrado.' }),
  );

  // Quitar un favorito borra también sus alertas: exige confirmación.
  app.delete<{ Params: { cardId: string; finish: string }; Querystring: { confirm?: string } }>(
    '/api/favorites/:cardId/:finish',
    async (req, reply) => {
      if (req.query.confirm !== 'true')
        return reply.code(400).send({ error: 'Falta confirmar (confirm=true).' });
      return removeFavorite(db, req.params.cardId, finishOf(req.params.finish))
        ? { ok: true }
        : reply.code(404).send({ error: 'Favorito no encontrado.' });
    },
  );

  app.post<{
    Body: { targetType?: AlertTarget; targetRef?: string; kind?: AlertKind; threshold?: number };
  }>('/api/alerts', async (req, reply) => {
    try {
      const id = createAlert(db, {
        targetType: req.body?.targetType as AlertTarget,
        targetRef: String(req.body?.targetRef ?? ''),
        kind: req.body?.kind as AlertKind,
        threshold: Number(req.body?.threshold),
      });
      return reply.code(201).send({ id });
    } catch (err) {
      if (err instanceof AlertError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });

  app.delete<{ Params: { id: string } }>('/api/alerts/:id', async (req, reply) =>
    deleteAlert(db, Number(req.params.id))
      ? { ok: true }
      : reply.code(404).send({ error: 'Alerta no encontrada.' }),
  );

  app.get('/api/alerts/triggered', async () => ({ alerts: evaluateAlerts(db) }));
}
