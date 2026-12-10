import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Db } from '../db/connection.js';
import { downloadFile, HTTP_HEADERS } from '../net/http.js';
import { type ImportStats, importScryfallFile } from './importer.js';

// Scryfall pide entre 50 y 100 ms entre peticiones a api.scryfall.com y guardar en caché
// los datos al menos 24 horas. Los archivos de *.scryfall.io no tienen ese límite.
const SOURCE = 'scryfall_default_cards';
const BULK_INFO_URL = 'https://api.scryfall.com/bulk-data/default-cards';
const MIN_HOURS_BETWEEN_SYNCS = 24;

export interface BulkInfo {
  type: string;
  download_uri: string;
  updated_at: string;
  size: number;
}

export interface SyncResult {
  status: 'imported' | 'up_to_date' | 'skipped_recent';
  remoteUpdatedAt?: string;
  stats?: ImportStats;
}

interface SyncStateRow {
  remote_updated_at: string | null;
  local_file: string | null;
  imported_at: string | null;
}

export async function fetchBulkInfo(fetchImpl: typeof fetch = fetch): Promise<BulkInfo> {
  const res = await fetchImpl(BULK_INFO_URL, { headers: HTTP_HEADERS });
  if (!res.ok) throw new Error(`Scryfall respondió ${res.status} al pedir el índice de bulk data`);
  return (await res.json()) as BulkInfo;
}

let running = false;
let lastResult: { at: string; status: SyncResult['status'] | 'error'; message?: string } | null =
  null;

export function isCatalogSyncRunning(): boolean {
  return running;
}

/** Resultado de la última sincronización lanzada en esta sesión del servidor. */
export function lastCatalogSync() {
  return lastResult;
}

export function recordCatalogResult(result: SyncResult | Error): void {
  lastResult =
    result instanceof Error
      ? { at: new Date().toISOString(), status: 'error', message: result.message }
      : { at: new Date().toISOString(), status: result.status };
}

/**
 * Sincroniza el catálogo con Scryfall: descarga el bulk data si hay una versión nueva
 * y lo importa. No hace nada si se importó hace menos de 24 horas (salvo force).
 */
export async function syncCatalog(opts: {
  db: Db;
  dataDir: string;
  force?: boolean;
  fetchImpl?: typeof fetch;
  onProgress?: (read: number) => void;
}): Promise<SyncResult> {
  if (running) throw new Error('Ya hay una sincronización del catálogo en curso');
  running = true;
  try {
    const { db, dataDir, force = false, fetchImpl = fetch } = opts;
    const state = db
      .prepare('SELECT remote_updated_at, local_file, imported_at FROM sync_state WHERE source = ?')
      .get(SOURCE) as SyncStateRow | undefined;

    if (!force && state?.imported_at) {
      const hours = (Date.now() - Date.parse(state.imported_at)) / 3_600_000;
      if (hours < MIN_HOURS_BETWEEN_SYNCS) return { status: 'skipped_recent' };
    }

    const info = await fetchBulkInfo(fetchImpl);
    if (
      !force &&
      state?.remote_updated_at === info.updated_at &&
      state.local_file &&
      existsSync(state.local_file)
    ) {
      return { status: 'up_to_date', remoteUpdatedAt: info.updated_at };
    }

    const dir = resolve(dataDir, 'scryfall');
    mkdirSync(dir, { recursive: true });
    const file = resolve(dir, 'default-cards.json');
    await downloadFile(info.download_uri, file, fetchImpl);

    const stats = await importScryfallFile(db, file, opts.onProgress);
    db.prepare(
      `INSERT INTO sync_state (source, remote_updated_at, local_file, imported_at, detail)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(source) DO UPDATE SET remote_updated_at = excluded.remote_updated_at,
         local_file = excluded.local_file, imported_at = excluded.imported_at, detail = excluded.detail`,
    ).run(SOURCE, info.updated_at, file, new Date().toISOString(), JSON.stringify(stats));

    return { status: 'imported', remoteUpdatedAt: info.updated_at, stats };
  } finally {
    running = false;
  }
}

export function getCatalogStatus(db: Db) {
  const state = db
    .prepare('SELECT remote_updated_at, imported_at, detail FROM sync_state WHERE source = ?')
    .get(SOURCE) as { remote_updated_at: string; imported_at: string; detail: string } | undefined;
  const counts = db
    .prepare(
      'SELECT (SELECT count(*) FROM cards) AS cards, (SELECT count(*) FROM card_names) AS names',
    )
    .get() as { cards: number; names: number };
  return {
    running,
    last: lastResult,
    cards: counts.cards,
    names: counts.names,
    remoteUpdatedAt: state?.remote_updated_at ?? null,
    importedAt: state?.imported_at ?? null,
    lastStats: state?.detail ? (JSON.parse(state.detail) as ImportStats) : null,
  };
}
