import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Db } from '../db/connection.js';

// Copias de seguridad de SQLite (APP-18): una diaria con rotación de 7 diarias y 4 semanales.

export const BACKUP_PREFIX = 'mtg-';

export function backupDir(dataDir: string): string {
  return join(dataDir, 'backups');
}

/** Copia en caliente con la API de copia de SQLite (segura con el servidor en marcha). */
export async function createBackup(db: Db, dataDir: string, now = new Date()): Promise<string> {
  const dir = backupDir(dataDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${BACKUP_PREFIX}${now.toISOString().slice(0, 10)}.db`);
  const tmp = `${file}.part`;
  await db.backup(tmp);
  renameSync(tmp, file);
  return file;
}

function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/**
 * Decide qué copias conservar: las 7 más recientes y, de las demás, la más reciente de cada una de las
 * 4 semanas anteriores. Devuelve los nombres de archivo que hay que borrar.
 */
export function backupsToDelete(files: string[], keepDaily = 7, keepWeekly = 4): string[] {
  const dated = files
    .map((f) => ({ f, date: f.match(/(\d{4}-\d{2}-\d{2})\.db$/)?.[1] }))
    .filter((x): x is { f: string; date: string } => Boolean(x.date))
    .sort((a, b) => b.date.localeCompare(a.date));
  const keep = new Set(dated.slice(0, keepDaily).map((x) => x.f));
  const weeks = new Set<string>();
  for (const x of dated.slice(keepDaily)) {
    const w = isoWeek(new Date(`${x.date}T00:00:00Z`));
    if (weeks.has(w) || weeks.size >= keepWeekly) continue;
    weeks.add(w);
    keep.add(x.f);
  }
  return dated.filter((x) => !keep.has(x.f)).map((x) => x.f);
}

export function rotateBackups(dataDir: string): string[] {
  const dir = backupDir(dataDir);
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith('.db'));
  const remove = backupsToDelete(files);
  for (const f of remove) rmSync(join(dir, f));
  return remove;
}

export function listBackups(dataDir: string): Array<{ file: string; bytes: number }> {
  const dir = backupDir(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith('.db'))
    .sort()
    .reverse()
    .map((f) => ({ file: f, bytes: statSync(join(dir, f)).size }));
}

/** Comprueba que una copia se abre y pasa la verificación de integridad de SQLite. */
export function verifyBackup(file: string): { ok: boolean; detail: string; tables: number } {
  const b = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const check = (b.prepare('PRAGMA integrity_check').get() as { integrity_check: string })
      .integrity_check;
    const tables = (
      b.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as {
        n: number;
      }
    ).n;
    return { ok: check === 'ok', detail: check, tables };
  } finally {
    b.close();
  }
}

/**
 * Restaura una copia sobre la base de datos. Debe hacerse con el servidor parado (lo usa el comando
 * `npm run db:restore`). Guarda antes la base actual como `.antes-de-restaurar`.
 */
export function restoreBackup(backupFile: string, dbPath: string): { previous: string | null } {
  const v = verifyBackup(backupFile);
  if (!v.ok) throw new Error(`La copia no pasa la verificación de integridad: ${v.detail}`);
  let previous: string | null = null;
  if (existsSync(dbPath)) {
    previous = `${dbPath}.antes-de-restaurar`;
    copyFileSync(dbPath, previous);
  }
  for (const suffix of ['-wal', '-shm']) if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix);
  copyFileSync(backupFile, dbPath);
  return { previous };
}
