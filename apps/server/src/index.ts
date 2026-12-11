import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/connection.js';
import { runMigrations } from './db/migrate.js';
import { seedSettings } from './db/seed.js';
import { startScheduler } from './jobs/scheduler.js';

const config = loadConfig();
const db = openDatabase(config.dbPath);
const { applied } = runMigrations(db);
if (applied.length > 0) {
  console.log(`Migraciones aplicadas: ${applied.join(', ')}`);
}
seedSettings(db);

const { n: cardCount } = db.prepare('SELECT count(*) AS n FROM cards').get() as { n: number };
if (cardCount === 0) {
  console.log(
    'El catálogo de cartas está vacío. Descárgalo desde la app (Realidad › Datos) o con: npm run catalog:sync',
  );
}

const app = await buildApp({ db, config, logger: true });

// Solo escucha en localhost: la app es de uso local (SPEC.md, sección 1).
await app.listen({ port: config.port, host: '127.0.0.1' });

// Trabajos locales automáticos (copias, evaluaciones, cifras de resúmenes, alertas). Sin descargas ni IA.
const stopScheduler = startScheduler(db, config.dataDir, (msg) => app.log.info(msg));

const shutdown = async () => {
  stopScheduler();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
