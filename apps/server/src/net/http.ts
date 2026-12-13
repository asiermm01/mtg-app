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

/**
 * Explica un fallo de red de fetch. Node solo dice «fetch failed»; la causa real (DNS, conexión
 * rechazada o cortada, certificado, tiempo agotado) va en `err.cause`.
 */
export function describeFetchError(err: unknown, url: string): string {
  const e = err as {
    message?: string;
    cause?: { code?: string; message?: string; cause?: { code?: string } };
  };
  const code = e.cause?.code ?? e.cause?.cause?.code;
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();
  const hints: Record<string, string> = {
    ENOTFOUND: 'no se encuentra el servidor (DNS)',
    EAI_AGAIN: 'fallo temporal de DNS',
    ECONNREFUSED: 'el servidor rechaza la conexión',
    ECONNRESET: 'la conexión se cortó',
    ETIMEDOUT: 'tiempo de conexión agotado',
    UND_ERR_CONNECT_TIMEOUT: 'tiempo de conexión agotado',
    UND_ERR_SOCKET: 'la conexión se cortó durante la descarga',
    UND_ERR_HEADERS_TIMEOUT: 'el servidor tardó demasiado en responder',
    UND_ERR_BODY_TIMEOUT: 'la descarga se quedó parada',
    CERT_HAS_EXPIRED: 'certificado caducado',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'no se puede verificar el certificado (¿antivirus o proxy?)',
    SELF_SIGNED_CERT_IN_CHAIN: 'certificado no fiable en la cadena (¿antivirus o proxy?)',
  };
  const why = (code && hints[code]) || e.cause?.message || e.message || 'error de red';
  return `no se pudo conectar con ${host}: ${why}${code ? ` [${code}]` : ''}`;
}

/** fetch con un reintento tras 2 s si falla la red (no si el servidor responde con error). */
async function fetchWithRetry(url: string, fetchImpl: typeof fetch): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchImpl(url, { headers: HTTP_HEADERS });
    } catch (err) {
      if (attempt >= 2) throw new Error(describeFetchError(err, url), { cause: err });
      // Espera solo con la red real (en los tests fetch es simulado).
      if (fetchImpl === globalThis.fetch) await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/** Descarga una URL a un archivo, escribiendo primero en un temporal para no dejar archivos a medias. */
export async function downloadFile(
  url: string,
  target: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  mkdirSync(dirname(target), { recursive: true });
  const res = await fetchWithRetry(url, fetchImpl);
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
    throw new Error(`descarga interrumpida: ${describeFetchError(err, url)}`, { cause: err });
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
