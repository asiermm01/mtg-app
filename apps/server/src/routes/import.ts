import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/connection.js';
import { commitManabox, previewManabox } from '../import/manabox.js';

interface ImportBody {
  csv: string;
  filename?: string;
  mode?: 'add' | 'replace';
}

export async function importRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;
  // Un CSV de varias miles de cartas ocupa unos pocos MB.
  const bodyLimit = 20 * 1024 * 1024;

  app.post<{ Body: ImportBody }>(
    '/api/import/manabox/preview',
    { bodyLimit },
    async (req, reply) => {
      try {
        const preview = previewManabox(db, req.body?.csv ?? '');
        // La vista previa devuelve todas las filas con problema y una muestra de las correctas.
        return {
          ...preview,
          rows: [
            ...preview.rows.filter((r) => r.problem),
            ...preview.rows.filter((r) => !r.problem).slice(0, 50),
          ],
        };
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );

  app.post<{ Body: ImportBody }>(
    '/api/import/manabox/commit',
    { bodyLimit },
    async (req, reply) => {
      const mode = req.body?.mode === 'replace' ? 'replace' : 'add';
      try {
        return commitManabox(db, req.body?.csv ?? '', {
          filename: req.body?.filename ?? 'manabox.csv',
          mode,
        });
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );
}
