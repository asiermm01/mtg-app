// Sincroniza los precios desde la terminal.
//   npm run prices:sync                    precios del día (no repite si se hizo hace menos de 20 h)
//   npm run prices:sync -- --force         repite aunque sea reciente
//   npm run prices:sync -- --backfill      además carga el historial de los últimos ~90 días
import { formatMoney } from '@mtg/shared';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrate.js';
import { seedSettings } from '../db/seed.js';
import { syncPrices } from './sync.js';

const args = process.argv.slice(2);
const config = loadConfig();
const db = openDatabase(config.dbPath);
runMigrations(db);
seedSettings(db);

try {
  const report = await syncPrices({
    db,
    dataDir: config.dataDir,
    force: args.includes('--force'),
    backfill: args.includes('--backfill'),
    log: (m) => console.log(m),
  });

  if (report.status === 'skipped_recent') {
    console.log('Los precios se actualizaron hace menos de 20 horas. Usa --force para repetir.');
  } else {
    console.log(`\nPrecios a fecha de ${report.asOfDate ?? 'desconocida'}:`);
    if (report.cardmarket) {
      console.log(
        `  Cardmarket: ${report.cardmarket.rows} precios (${report.cardmarket.unmatchedProducts} productos sin carta en el catálogo)`,
      );
    }
    if (report.mtgjson) {
      console.log(
        `  MTGJSON: ${report.mtgjson.rows} precios (${report.mtgjson.unmapped} uuid sin carta en el catálogo)`,
      );
    }
    if (report.backfill) {
      console.log(
        `  Historial inicial: ${report.backfill.rows} filas en ${report.backfill.days} días`,
      );
    }
    console.log(`  Historial del día: ${report.historyRows ?? 0} filas`);
    for (const w of report.warnings) console.log(`  Aviso: ${w}`);
    console.log(`  Tiempo: ${((report.ms ?? 0) / 1000).toFixed(1)} s`);

    // Ejemplo para comprobar a simple vista que los precios tienen sentido.
    const sample = db
      .prepare(
        `SELECT c.name, c.set_code, l.amount_cents FROM price_latest l JOIN cards c ON c.id = l.card_id
         WHERE l.source_id = 'cardmarket_guide' AND l.price_type = 'trend' AND l.finish = 'nonfoil'
         ORDER BY l.amount_cents DESC LIMIT 3`,
      )
      .all() as Array<{ name: string; set_code: string; amount_cents: number }>;
    if (sample.length > 0) {
      console.log('  Más caras según Cardmarket:');
      for (const s of sample) {
        console.log(`    ${s.name} (${s.set_code.toUpperCase()}): ${formatMoney(s.amount_cents)}`);
      }
    }
  }
} catch (err) {
  console.error(`Error: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
