import type { FastifyInstance } from 'fastify';
import { BLOCK_CHECK_URL, BLOCK_HINT, blockSuspected, checkSources } from '../net/sources.js';

// Comprobación rápida de conexión con las fuentes de datos (solo cuando se pide).
export async function sourcesRoutes(
  app: FastifyInstance,
  opts: { fetchImpl?: typeof fetch },
): Promise<void> {
  app.get('/api/sources/check', async () => {
    const checks = await checkSources(opts.fetchImpl);
    const suspected = blockSuspected(checks);
    return {
      checks,
      blockSuspected: suspected,
      hint: suspected ? BLOCK_HINT : null,
      checkUrl: BLOCK_CHECK_URL,
    };
  });
}
