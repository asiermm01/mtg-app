import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/connection.js';
import {
  cardReviewHistory,
  compareReviews,
  createReview,
  exportReviewsCsv,
  listReviews,
} from '../reviews/service.js';

export async function reviewRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;

  app.get('/api/reviews', async () => ({ reviews: listReviews(db) }));

  app.post<{ Body: { note?: string } | undefined }>('/api/reviews', async (req, reply) => {
    const review = createReview(db, req.body?.note?.trim() || null);
    return reply.code(201).send({ review });
  });

  app.get('/api/reviews/export.csv', async (_req, reply) => {
    const date = new Date().toISOString().slice(0, 10);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="revisiones-precios-${date}.csv"`)
      .send(exportReviewsCsv(db));
  });

  app.get<{ Params: { cardId: string }; Querystring: { finish?: string } }>(
    '/api/reviews/card/:cardId',
    async (req) => ({
      history: cardReviewHistory(
        db,
        req.params.cardId,
        (['foil', 'etched'].includes(req.query.finish ?? '') ? req.query.finish : 'nonfoil') as
          | 'nonfoil'
          | 'foil'
          | 'etched',
      ),
    }),
  );

  // Detalle de una revisión con sus variaciones frente a la anterior o frente a `against`.
  app.get<{ Params: { id: string }; Querystring: { against?: string } }>(
    '/api/reviews/:id',
    async (req, reply) => {
      const against = req.query.against ? Number(req.query.against) : undefined;
      const result = compareReviews(db, Number(req.params.id), against);
      return result ?? reply.code(404).send({ error: 'Revisión no encontrada.' });
    },
  );
}
