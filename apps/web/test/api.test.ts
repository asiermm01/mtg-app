import { describe, expect, it } from 'vitest';
import { fetchHealth } from '../src/api';

function fakeFetch(status: number, body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

describe('fetchHealth', () => {
  it('acepta una respuesta válida', async () => {
    const health = await fetchHealth(
      fakeFetch(200, {
        status: 'ok',
        version: '0.1.0',
        database: { ok: true, migrations: 1 },
        aiConfigured: false,
      }),
    );
    expect(health.database.ok).toBe(true);
  });

  it('rechaza una respuesta que no cumple el contrato', async () => {
    await expect(fetchHealth(fakeFetch(200, { status: 'ok' }))).rejects.toThrow();
  });

  it('informa del error si el servidor falla', async () => {
    await expect(fetchHealth(fakeFetch(500, {}))).rejects.toThrow(/500/);
  });
});
