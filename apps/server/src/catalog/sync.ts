import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { Db } from '../db/connection.js';
import { type ImportStats, importScryfallFile } from './importer.js';

// Scryfall pide entre 50 y 100 ms entre peticiones a api.scryfall.com y guardar en caché
// los datos al menos 24 horas. Los archivos de *.scryfall.io no tienen ese límite.
// Se envían User-Agent y Accept identificando la app.
export const SCRYFALL_HEADERS = {
  'User-Agent': 'mtg-app/0.1 (uso personal local; github.com/asiermm01/mtg-app)',
  Accept: 'application/json;q=0.9,*/*;q=0.8',
};

const SOURCE = 'scryfall_default_cards';
const BULK_INFO_URL = 'https://api.scryfall.com/bulk-data/default-cards';
const MIN_HOURS_BETWEEN_SYNCS = 24;

export interface BulkInfo {
  type: string;
  /** Formato actual: JSON Lines (una carta por línea) comprimido con gzip. */
  jsonl_download_uri?: string;
  /** Formato antiguo: un array JSON sin comprimir. Scryfall ya no lo envía. */
  download_uri?: string;
  updated_at: string;
  size?: number;
  compressed_size?: number;
}

/** Elige la descarga disponible y el nombre de archivo local (la extensión indica el formato). */
export function pickDownload(info: BulkInfo): { url: string; fileName: string } {
  if (info.jsonl_download_uri) {
    return { url: info.jsonl_download_uri, fileName: 'default-cards.jsonl.gz' };
  }
  if (info.download_uri) return { url: info.download_uri, fileName: 'default-cards.json' };
  throw new Error('El índice de bulk data de Scryfall no incluye ninguna URL de descarga');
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
  const res = await fetchImpl(BULK_INFO_URL, { headers: SCRYFALL_HEADERS });
  if (!res.ok) throw new Error(`Scryfall respondió ${res.status} al pedir el índice de bulk data`);
  return (await res.json()) as BulkInfo;
}

async function downloadTo(url: string, target: string, fetchImpl: typeof fetch): Promise<void> {
  const res = await fetchImpl(url, { headers: SCRYFALL_HEADERS });
  if (!res.ok || !res.body) throw new Error(`Descarga fallida (${res.status}): ${url}`);
  const tmp = `${target}.part`;
  try {
    await pipeline(
      Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>),
      createWriteStream(tmp),
    );
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

let running = false;

export function isCatalogSyncRunning(): boolean {
  return running;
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
    const { url, fileName } = pickDownload(info);
    const file = resolve(dir, fileName);
    await downloadTo(url, file, fetchImpl);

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
    cards: counts.cards,
    names: counts.names,
    remoteUpdatedAt: state?.remote_updated_at ?? null,
    importedAt: state?.imported_at ?? null,
    lastStats: state?.detail ? (JSON.parse(state.detail) as ImportStats) : null,
  };
}
