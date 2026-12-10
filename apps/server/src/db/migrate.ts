import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.js';
import { type Db, openDatabase } from './connection.js';

// Las migraciones son archivos SQL numerados en apps/server/migrations.
// Para cambiar el esquema: añade un archivo nuevo (0002_..., 0003_...) y nunca edites uno aplicado.
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

export interface MigrationResult {
  applied: string[];
  total: number;
}

export function runMigrations(db: Db, dir: string = MIGRATIONS_DIR): MigrationResult {
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);

  const files = readdirSync(dir)
    .filter((file) => /^\d{4}_.+\.sql$/.test(file))
    .sort();
  const done = new Set(
    db
      .prepare('SELECT name FROM _migrations')
      .all()
      .map((row) => (row as { name: string }).name),
  );

  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = readFileSync(resolve(dir, file), 'utf8');
    const apply = db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(
        file,
        new Date().toISOString(),
      );
    });
    apply();
    applied.push(file);
  }

  return { applied, total: files.length };
}

export function countAppliedMigrations(db: Db): number {
  const row = db.prepare('SELECT count(*) AS n FROM _migrations').get() as { n: number };
  return row.n;
}

// Uso directo: npm run db:migrate
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  const result = runMigrations(db);
  console.log(
    result.applied.length > 0
      ? `Migraciones aplicadas: ${result.applied.join(', ')}`
      : 'La base de datos ya estaba al día.',
  );
  db.close();
}
