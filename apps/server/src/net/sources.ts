import { CARDMARKET_GUIDE_URL } from '../prices/cardmarket.js';
import { ECB_90D_URL } from '../prices/fx.js';
import { describeFetchError, HTTP_HEADERS } from './http.js';

// Comprobación rápida de las fuentes de datos (sin descargar nada pesado): si una no responde y
// otras sí, lo más probable en España es un bloqueo de la operadora durante los partidos de LaLiga.

export const BLOCK_CHECK_URL = 'https://hayahora.futbol';

export const SOURCES = [
  { id: 'scryfall', name: 'Scryfall (catálogo)', url: 'https://api.scryfall.com/bulk-data' },
  { id: 'cardmarket', name: 'Cardmarket (guía de precios)', url: CARDMARKET_GUIDE_URL },
  {
    id: 'mtgjson',
    name: 'MTGJSON (media de plataformas e historial)',
    url: 'https://mtgjson.com/api/v5/Meta.json',
  },
  { id: 'ecb', name: 'BCE (tipos de cambio)', url: ECB_90D_URL },
] as const;

export interface SourceCheck {
  id: string;
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

/** Marca de los mensajes de fallo de red (los que genera describeFetchError). */
export const NETWORK_FAILURE = 'no se pudo conectar con';

export const BLOCK_HINT =
  'Si estás en España y hay partido de LaLiga, lo más probable es un bloqueo de tu operadora (no de la app): ' +
  `vuelve a intentarlo fuera de horario o con otra conexión, como los datos del móvil. Compruébalo en ${BLOCK_CHECK_URL}`;

export async function checkSources(
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 6000,
): Promise<SourceCheck[]> {
  return Promise.all(
    SOURCES.map(async (s) => {
      const t0 = Date.now();
      try {
        // HEAD: solo pregunta si el servidor contesta. Cualquier respuesta HTTP cuenta como alcanzable.
        const res = await fetchImpl(s.url, {
          method: 'HEAD',
          headers: HTTP_HEADERS,
          signal: AbortSignal.timeout(timeoutMs),
        });
        return {
          id: s.id,
          name: s.name,
          ok: true,
          ms: Date.now() - t0,
          detail: `responde (${res.status})`,
        };
      } catch (err) {
        const aborted =
          (err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError';
        return {
          id: s.id,
          name: s.name,
          ok: false,
          ms: Date.now() - t0,
          detail: aborted ? `no responde en ${timeoutMs / 1000} s` : describeFetchError(err, s.url),
        };
      }
    }),
  );
}

/** Pista de bloqueo: alguna fuente falla por red y al menos otra responde. */
export function blockSuspected(checks: Array<{ ok: boolean }>): boolean {
  return checks.some((c) => !c.ok) && checks.some((c) => c.ok);
}

/** Añade la pista de LaLiga a los avisos de una actualización si alguno es un fallo de red. */
export function withBlockHint(warnings: string[]): string[] {
  const network = warnings.some((w) => w.includes(NETWORK_FAILURE) || w.includes('fetch failed'));
  return network && !warnings.includes(BLOCK_HINT) ? [...warnings, BLOCK_HINT] : warnings;
}
