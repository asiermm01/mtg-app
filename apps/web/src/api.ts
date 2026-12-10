import { HealthResponse } from '@mtg/shared';

/** Consulta el estado del servidor y valida la respuesta con el contrato compartido. */
export async function fetchHealth(fetchImpl: typeof fetch = fetch): Promise<HealthResponse> {
  const res = await fetchImpl('/api/health');
  if (!res.ok) {
    throw new Error(`El servidor respondió ${res.status}`);
  }
  return HealthResponse.parse(await res.json());
}
