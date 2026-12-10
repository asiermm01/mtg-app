// Sincroniza el catálogo de Scryfall desde la terminal.
//   npm run catalog:sync -w @mtg/server            descarga si hay versión nueva e importa
//   npm run catalog:sync -w @mtg/server -- --force  fuerza la descarga
//   npm run catalog:sync -w @mtg/server -- --file ruta.jsonl.gz   importa un archivo ya descargado (.json, .jsonl, con .gz opcional)
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrate.js';
import { importScryfallFile } from './importer.js';
import { syncCatalog } from './sync.js';

const args = process.argv.slice(2);
const fileIndex = args.indexOf('--file');
const config = loadConfig();
const db = openDatabase(config.dbPath);
runMigrations(db);

const progress = (read: number) =>
  process.stdout.write(`\r${read.toLocaleString('es-ES')} cartas leídas…`);

try {
  if (fileIndex >= 0) {
    const file = args[fileIndex + 1];
    if (!file) throw new Error('Falta la ruta después de --file');
    const stats = await importScryfallFile(db, file, progress);
    console.log(
      `\nImportadas ${stats.imported} cartas (${stats.names} nombres) en ${stats.ms} ms.`,
    );
  } else {
    const result = await syncCatalog({
      db,
      dataDir: config.dataDir,
      force: args.includes('--force'),
      onProgress: progress,
    });
    if (result.status === 'imported' && result.stats) {
      console.log(
        `\nCatálogo actualizado (${result.remoteUpdatedAt}): ${result.stats.imported} cartas, ${result.stats.names} nombres, ${result.stats.ms} ms.`,
      );
    } else if (result.status === 'up_to_date') {
      console.log('El catálogo ya estaba al día.');
    } else {
      console.log('El catálogo se importó hace menos de 24 horas. Usa --force para repetir.');
    }
  }
} finally {
  db.close();
}
