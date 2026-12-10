import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

// Cabeceras que identifican la app ante las fuentes externas (Scryfall las pide).
export const HTTP_HEADERS = {
  'User-Agent': 'mtg-app/0.1 (uso personal local; github.com/asiermm01/mtg-app)',
  Accept: 'application/json;q=0.9,*/*;q=0.8',
};

export interface DownloadResult {
  file: string;
  /** true si la descarga falló y se usó la última copia guardada. */
  fromCache: boolean;
  error?: string;
}

/** Descarga una URL a un archivo, escribiendo primero en un temporal para no dejar archivos a medias. */
export async function downloadFile(
  url: string,
  target: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  mkdirSync(dirname(target), { recursive: true });
  const res = await fetchImpl(url, { headers: HTTP_HEADERS });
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

/**
 * Descarga y, si falla (sin red, fuente caída), usa la última copia guardada.
 * Así la app sigue funcionando sin conexión con los últimos datos disponibles.
 */
export async function downloadOrUseCache(
  url: string,
  target: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DownloadResult> {
  try {
    await downloadFile(url, target, fetchImpl);
    return { file: target, fromCache: false };
  } catch (err) {
    if (existsSync(target)) {
      return { file: target, fromCache: true, error: (err as Error).message };
    }
    throw err;
  }
}

/** Antigüedad de un archivo en horas, o Infinity si no existe. */
export function fileAgeHours(path: string): number {
  if (!existsSync(path)) return Number.POSITIVE_INFINITY;
  return (Date.now() - statSync(path).mtimeMs) / 3_600_000;
}
