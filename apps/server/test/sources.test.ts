import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { BLOCK_HINT, blockSuspected, checkSources, withBlockHint } from '../src/net/sources.js';

const blockedMtgjson = (async (url: string | URL) => {
  if (String(url).includes('mtgjson.com'))
    throw Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }),
    });
  return new Response(null, { status: 200 });
}) as unknown as typeof fetch;

describe('aviso de bloqueos (LaLiga)', () => {
  it('detecta una fuente caída mientras otras responden', async () => {
    const checks = await checkSources(blockedMtgjson);
    expect(checks.find((c) => c.id === 'mtgjson')).toMatchObject({
      ok: false,
      detail: expect.stringContaining('[ECONNRESET]'),
    });
    expect(checks.filter((c) => c.ok)).toHaveLength(3);
    expect(blockSuspected(checks)).toBe(true);
    expect(blockSuspected(checks.map((c) => ({ ...c, ok: false })))).toBe(false);
  });

  it('añade la pista a los avisos de red, una sola vez', () => {
    const w = withBlockHint([
      'Sin precios de MTGJSON: no se pudo conectar con mtgjson.com: la conexión se cortó [ECONNRESET]',
    ]);
    expect(w.at(-1)).toBe(BLOCK_HINT);
    expect(withBlockHint(w)).toHaveLength(2);
    expect(withBlockHint(['No hay precios nuevos de ninguna fuente'])).toHaveLength(1);
  });

  it('ruta de comprobación', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const app = await buildApp({
      db,
      config: { ...loadConfig({}), anthropicApiKey: undefined },
      fetchImpl: blockedMtgjson,
    });
    const r = (await app.inject({ url: '/api/sources/check' })).json();
    expect(r).toMatchObject({
      blockSuspected: true,
      hint: BLOCK_HINT,
      checkUrl: 'https://hayahora.futbol',
    });
    await app.close();
  });
});
