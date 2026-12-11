import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.js';
import { backupDir, listBackups, restoreBackup } from './backup.js';

// npm run db:restore -- <archivo>   (con el servidor parado)
// Sin argumentos, lista las copias disponibles.
const config = loadConfig();
const arg = process.argv[2];
if (!arg) {
  const list = listBackups(config.dataDir);
  console.log(list.length ? 'Copias disponibles:' : 'No hay copias en data/backups.');
  for (const b of list) console.log(`  ${b.file}  (${(b.bytes / 1_048_576).toFixed(1)} MB)`);
  console.log('\nUso: npm run db:restore -- mtg-AAAA-MM-DD.db   (para el servidor antes)');
  process.exit(0);
}
const file = existsSync(arg) ? arg : join(backupDir(config.dataDir), arg);
const { previous } = restoreBackup(file, config.dbPath);
console.log(`Restaurada ${file} en ${config.dbPath}.`);
if (previous) console.log(`La base anterior se ha guardado en ${previous}.`);
