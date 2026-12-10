import type { HealthResponse } from '@mtg/shared';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';
import { countAppliedMigrations } from '../db/migrate.js';

export async function healthRoutes(
  app: FastifyInstance,
  opts: { db: Db; config: AppConfig; version: string },
): Promise<void> {
  app.get('/api/health', async (): Promise<HealthResponse> => {
    let ok = true;
    let migrations = 0;
    try {
      opts.db.prepare('SELECT 1').get();
      migrations = countAppliedMigrations(opts.db);
    } catch {
      ok = false;
    }
    return {
      status: 'ok',
      version: opts.version,
      database: { ok, migrations },
      aiConfigured: Boolean(opts.config.anthropicApiKey),
    };
  });
}
