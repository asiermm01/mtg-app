import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Db } from '../db/connection.js';
import { readSetting } from '../prices/store.js';
import { commitManabox, previewManabox } from './manabox.js';

// APP-20: actualizar la colección desde ManaBox con un clic. En el móvil exporto el CSV a una carpeta
// sincronizada (Google Drive, iCloud, OneDrive); aquí se busca el CSV más reciente de esa carpeta, se
// enseñan las diferencias y, al confirmar, se reemplaza lo importado de ManaBox sin tocar lo añadido a
// mano. Sin APIs privadas de ManaBox: solo el archivo exportado.

export class FolderError extends Error {}

const MAX_BYTES = 20 * 1024 * 1024;

/** Ruta absoluta de la carpeta (admite «~»). */
export function expandFolder(raw: string): string {
  const t = raw.trim();
  if (t === '~') return homedir();
  if (t.startsWith('~/') || t.startsWith('~\\')) return join(homedir(), t.slice(2));
  return resolve(t);
}

export function isFolder(raw: string): boolean {
  if (!raw.trim()) return false;
  try {
    const p = expandFolder(raw);
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Carpeta configurada: ajuste de la app o, si está vacío, MANABOX_DIR del .env. */
export function configuredFolder(db: Db, envDir?: string): string | null {
  const setting = readSetting(db, 'manaboxFolder', '');
  const raw = setting.trim() || envDir?.trim() || '';
  return raw ? expandFolder(raw) : null;
}

export interface LatestCsv {
  name: string;
  path: string;
  modifiedAt: string;
  size: number;
}

export function findLatestCsv(folder: string): LatestCsv | null {
  if (!isFolder(folder)) throw new FolderError(`La carpeta no existe: ${folder}`);
  let best: LatestCsv | null = null;
  for (const name of readdirSync(folder)) {
    if (!name.toLowerCase().endsWith('.csv')) continue;
    const path = join(folder, name);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(path);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    const modifiedAt = st.mtime.toISOString();
    if (!best || modifiedAt > best.modifiedAt) best = { name, path, modifiedAt, size: st.size };
  }
  return best;
}

export interface DiffEntry {
  cardId: string;
  name: string;
  setCode: string;
  finish: string;
  language: string;
  condition: string;
  before: number;
  after: number;
}

export interface ManaboxDiff {
  added: DiffEntry[];
  changed: DiffEntry[];
  removed: DiffEntry[];
  unitsBefore: number;
  unitsAfter: number;
  skipped: Array<{ line: number; name: string; problem: string }>;
  manualUnits: number;
}

const sigOf = (r: { cardId: string; finish: string; language: string; condition: string }) =>
  `${r.cardId}|${r.finish}|${r.language}|${r.condition}`;

/** Diferencias entre lo importado de ManaBox ahora y el CSV nuevo (lo añadido a mano no cambia). */
export function diffManabox(db: Db, csv: string): ManaboxDiff {
  const preview = previewManabox(db, csv);
  const current = db
    .prepare(
      `SELECT ci.card_id, ci.finish, ci.language, ci.condition, SUM(ci.quantity) AS q
       FROM collection_items ci WHERE ci.source = 'csv:manabox'
       GROUP BY ci.card_id, ci.finish, ci.language, ci.condition`,
    )
    .all() as Array<{
    card_id: string;
    finish: string;
    language: string;
    condition: string;
    q: number;
  }>;
  const before = new Map(current.map((r) => [sigOf({ cardId: r.card_id, ...r }), r.q]));
  const after = new Map<string, number>();
  for (const r of preview.rows) {
    if (r.problem !== null || !r.cardId) continue;
    const sig = sigOf({ ...r, cardId: r.cardId });
    after.set(sig, (after.get(sig) ?? 0) + r.quantity);
  }
  const info = db.prepare('SELECT name, set_code FROM cards WHERE id = ?');
  const entry = (sig: string): DiffEntry => {
    const [cardId = '', finish = '', language = '', condition = ''] = sig.split('|');
    const c = info.get(cardId) as { name: string; set_code: string } | undefined;
    return {
      cardId,
      name: c?.name ?? cardId,
      setCode: c?.set_code ?? '',
      finish,
      language,
      condition,
      before: before.get(sig) ?? 0,
      after: after.get(sig) ?? 0,
    };
  };
  const added: DiffEntry[] = [];
  const changed: DiffEntry[] = [];
  const removed: DiffEntry[] = [];
  for (const sig of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(sig) ?? 0;
    const a = after.get(sig) ?? 0;
    if (b === a) continue;
    if (b === 0) added.push(entry(sig));
    else if (a === 0) removed.push(entry(sig));
    else changed.push(entry(sig));
  }
  const byName = (x: DiffEntry, y: DiffEntry) => x.name.localeCompare(y.name);
  const manual = db
    .prepare(
      "SELECT COALESCE(SUM(quantity), 0) AS n FROM collection_items WHERE source != 'csv:manabox'",
    )
    .get() as { n: number };
  return {
    added: added.sort(byName),
    changed: changed.sort(byName),
    removed: removed.sort(byName),
    unitsBefore: [...before.values()].reduce((s, q) => s + q, 0),
    unitsAfter: [...after.values()].reduce((s, q) => s + q, 0),
    skipped: preview.rows
      .filter((r) => r.problem !== null)
      .map((r) => ({ line: r.line, name: r.name, problem: r.problem as string })),
    manualUnits: manual.n,
  };
}

export function lastManaboxImport(db: Db): { at: string; filename: string } | null {
  const r = db
    .prepare(
      `SELECT committed_at AS at, filename FROM import_batches
       WHERE format = 'manabox' AND status = 'committed' ORDER BY committed_at DESC, id DESC LIMIT 1`,
    )
    .get() as { at: string; filename: string } | undefined;
  return r ?? null;
}

function readCsv(file: LatestCsv): string {
  if (file.size > MAX_BYTES)
    throw new FolderError('El CSV pasa de 20 MB: no parece una exportación de ManaBox.');
  return readFileSync(file.path, 'utf8');
}

export interface FolderStatus {
  folder: string | null;
  exists: boolean;
  latest: Omit<LatestCsv, 'path'> | null;
  lastImportAt: string | null;
  /** El CSV más reciente es justo el que importé la última vez. */
  alreadyImported: boolean;
  /** El CSV más reciente es anterior a la última importación (probablemente no exportaste de nuevo). */
  olderThanLastImport: boolean;
  diff: ManaboxDiff | null;
}

export function folderStatus(db: Db, envDir?: string): FolderStatus {
  const folder = configuredFolder(db, envDir);
  const last = lastManaboxImport(db);
  const base = {
    folder,
    lastImportAt: last?.at ?? null,
    alreadyImported: false,
    olderThanLastImport: false,
  };
  if (!folder || !isFolder(folder)) return { ...base, exists: false, latest: null, diff: null };
  const latest = findLatestCsv(folder);
  if (!latest) return { ...base, exists: true, latest: null, diff: null };
  const { path: _p, ...pub } = latest;
  const already = last !== null && last.filename === latest.name && latest.modifiedAt <= last.at;
  return {
    ...base,
    exists: true,
    latest: pub,
    alreadyImported: already,
    olderThanLastImport: !already && last !== null && latest.modifiedAt < last.at,
    diff: diffManabox(db, readCsv(latest)),
  };
}

/** Importa el CSV más reciente en modo reemplazo. `expectedName` evita importar otro archivo si ha cambiado. */
export function importLatest(
  db: Db,
  opts: { envDir?: string; expectedName: string; confirm: boolean },
) {
  if (!opts.confirm)
    throw new FolderError('Confirma la actualización: se reemplaza lo importado de ManaBox.');
  const folder = configuredFolder(db, opts.envDir);
  if (!folder) throw new FolderError('Configura antes la carpeta de ManaBox.');
  const latest = findLatestCsv(folder);
  if (!latest) throw new FolderError('No hay ningún CSV en la carpeta.');
  if (latest.name !== opts.expectedName)
    throw new FolderError(
      `El CSV más reciente ha cambiado (${latest.name}). Vuelve a revisar las diferencias.`,
    );
  return commitManabox(db, readCsv(latest), { filename: latest.name, mode: 'replace' });
}
