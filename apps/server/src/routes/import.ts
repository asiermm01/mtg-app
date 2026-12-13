import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';
import { FolderError, folderStatus, importLatest } from '../import/folder.js';
import { commitManabox, previewManabox } from '../import/manabox.js';

interface ImportBody {
  csv: string;
  filename?: string;
  mode?: 'add' | 'replace';
}

export async function importRoutes(
  app: FastifyInstance,
  opts: { db: Db; config?: AppConfig },
): Promise<void> {
  const { db } = opts;
  const envDir = opts.config?.manaboxDir;

  // APP-20: estado de la carpeta sincronizada y diferencias con el CSV más reciente (sin importar nada).
  app.get('/api/import/manabox/folder', async (_req, reply) => {
    try {
      return folderStatus(db, envDir);
    } catch (err) {
      if (err instanceof FolderError) return reply.code(400).send({ error: err.message });
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post<{ Body: { fileName?: string; confirm?: boolean } }>(
    '/api/import/manabox/folder/import',
    async (req, reply) => {
      try {
        return importLatest(db, {
          envDir,
          expectedName: req.body?.fileName ?? '',
          confirm: req.body?.confirm === true,
        });
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );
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
