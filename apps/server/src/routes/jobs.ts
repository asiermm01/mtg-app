import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';
import { listBackups } from '../jobs/backup.js';
import { JOBS, jobStatus, runJob } from '../jobs/scheduler.js';

export async function jobRoutes(
  app: FastifyInstance,
  opts: { db: Db; config: AppConfig },
): Promise<void> {
  const { db, config } = opts;

  app.get('/api/jobs', async () => ({ jobs: jobStatus(db), backups: listBackups(config.dataDir) }));

  // Ejecutar ahora un trabajo (todos son locales: ni descargas ni IA).
  app.post<{ Params: { id: string } }>('/api/jobs/:id/run', async (req, reply) => {
    const job = JOBS.find((j) => j.id === req.params.id);
    if (!job) return reply.code(404).send({ error: 'Trabajo no encontrado.' });
    const started = await runJob(db, config.dataDir, job);
    return started ? { ok: true } : reply.code(409).send({ error: 'Ya está en marcha.' });
  });
}
