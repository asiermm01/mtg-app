import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import type { Db } from './db/connection.js';
import { aiRoutes } from './routes/ai.js';
import { cardRoutes } from './routes/cards.js';
import { chatRoutes } from './routes/chat.js';
import { collectionRoutes } from './routes/collection.js';
import { favoriteRoutes } from './routes/favorites.js';
import { healthRoutes } from './routes/health.js';
import { importRoutes } from './routes/import.js';
import { jobRoutes } from './routes/jobs.js';
import { moverRoutes } from './routes/movers.js';
import { platformRoutes } from './routes/platforms.js';
import { priceRoutes } from './routes/prices.js';
import { proxyRoutes } from './routes/proxies.js';
import { reviewRoutes } from './routes/reviews.js';
import { sealedRoutes } from './routes/sealed.js';
import { sellableRoutes } from './routes/sellable.js';
import { settingsRoutes } from './routes/settings.js';
import { simulationRoutes } from './routes/simulations.js';
import { sourcesRoutes } from './routes/sources.js';
import { speculationRoutes } from './routes/speculation.js';
import { summaryRoutes } from './routes/summaries.js';
import { usageRoutes } from './routes/usage.js';

export const VERSION = '0.1.0';

export async function buildApp(deps: {
  db: Db;
  config: AppConfig;
  logger?: boolean;
  /** Para tests: sustituye a fetch en las llamadas a la API de Claude. */
  fetchImpl?: typeof fetch;
}): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });
  await app.register(healthRoutes, { db: deps.db, config: deps.config, version: VERSION });
  await app.register(cardRoutes, { db: deps.db, config: deps.config });
  await app.register(priceRoutes, { db: deps.db, config: deps.config });
  await app.register(collectionRoutes, { db: deps.db });
  await app.register(importRoutes, { db: deps.db, config: deps.config });
  await app.register(reviewRoutes, { db: deps.db });
  await app.register(moverRoutes, { db: deps.db });
  await app.register(favoriteRoutes, { db: deps.db });
  await app.register(proxyRoutes, { db: deps.db });
  await app.register(usageRoutes, { db: deps.db });
  await app.register(platformRoutes, { db: deps.db });
  await app.register(simulationRoutes, { db: deps.db });
  await app.register(sellableRoutes, { db: deps.db });
  await app.register(sourcesRoutes, { fetchImpl: deps.fetchImpl });
  await app.register(sealedRoutes, { db: deps.db, config: deps.config, fetchImpl: deps.fetchImpl });
  await app.register(speculationRoutes, { db: deps.db });
  await app.register(jobRoutes, { db: deps.db, config: deps.config });
  await app.register(settingsRoutes, { db: deps.db });
  await app.register(chatRoutes, { db: deps.db, config: deps.config, fetchImpl: deps.fetchImpl });
  await app.register(summaryRoutes, {
    db: deps.db,
    config: deps.config,
    fetchImpl: deps.fetchImpl,
  });
  await app.register(aiRoutes, { db: deps.db, config: deps.config, fetchImpl: deps.fetchImpl });
  return app;
}
