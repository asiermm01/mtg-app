import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Db } from '../db/connection.js';
import { downloadFile, HTTP_HEADERS } from '../net/http.js';
import { withBlockHint } from '../net/sources.js';
import { type ImportStats, importScryfallFile } from './importer.js';

// Scryfall pide entre 50 y 100 ms entre peticiones a api.scryfall.com y guardar en caché
// los datos al menos 24 horas. Los archivos de *.scryfall.io no tienen ese límite.
const SOURCE = 'scryfall_default_cards';
const BULK_INFO_URL = 'https://api.scryfall.com/bulk-data/default-cards';
const BULK_LIST_URL = 'https://api.scryfall.com/bulk-data';
const BULK_TYPE = 'default_cards';
const MIN_HOURS_BETWEEN_SYNCS = 24;

export interface BulkInfo {
  type: string;
  download_uri: string;
  updated_at: string;
  size?: number;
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

type RawBulk = Record<string, unknown>;

/**
 * URL de descarga de un objeto bulk_data. Scryfall publicaba `download_uri` (array JSON); en 2026
 * lo cambió por `jsonl_download_uri` (JSON Lines). El importador lee los dos formatos.
 */
function downloadUrlOf(o: RawBulk): string | null {
  for (const key of ['download_uri', 'jsonl_download_uri', 'permalink_uri']) {
    const v = o[key];
    if (typeof v === 'string' && /^https?:\/\//.test(v)) return v;
  }
  return null;
}

function toInfo(o: RawBulk, url: string): BulkInfo {
  return {
    type: String(o.type ?? BULK_TYPE),
    download_uri: url,
    updated_at: typeof o.updated_at === 'string' ? o.updated_at : new Date().toISOString(),
    size: typeof o.size === 'number' ? o.size : undefined,
  };
}

async function getJson(url: string, fetchImpl: typeof fetch): Promise<RawBulk> {
  const res = await fetchImpl(url, { headers: HTTP_HEADERS });
  if (!res.ok) throw new Error(`Scryfall respondió ${res.status} al pedir ${url}`);
  return (await res.json()) as RawBulk;
}

/**
 * Índice del bulk data «default_cards». Primero el objeto directo; si no trae una URL de descarga
 * válida, la lista completa de /bulk-data. Si tampoco, un error que dice qué campos llegaron.
 */
export async function fetchBulkInfo(fetchImpl: typeof fetch = fetch): Promise<BulkInfo> {
  let seen: string[] = [];
  try {
    const one = await getJson(BULK_INFO_URL, fetchImpl);
    const url = one.object !== 'error' ? downloadUrlOf(one) : null;
    if (url) return toInfo(one, url);
    seen = Object.keys(one);
  } catch (err) {
    seen = [`error: ${(err as Error).message}`];
  }
  const list = await getJson(BULK_LIST_URL, fetchImpl);
  const items = Array.isArray(list.data) ? (list.data as RawBulk[]) : [];
  const entry = items.find((i) => i.type === BULK_TYPE);
  const url = entry ? downloadUrlOf(entry) : null;
  if (entry && url) return toInfo(entry, url);
  throw new Error(
    `Scryfall no ha devuelto la URL del archivo de cartas. Campos recibidos: ${seen.join(', ') || 'ninguno'}` +
      `${entry ? `; en la lista: ${Object.keys(entry).join(', ')}` : `; la lista no tiene «${BULK_TYPE}»`}.`,
  );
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
      ? {
          at: new Date().toISOString(),
          status: 'error',
          message: withBlockHint([result.message]).join(' '),
        }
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
