import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeFetchError, downloadFile } from '../src/net/http.js';

const netError = (code: string) =>
  Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error(`connect ${code}`), { code }),
  });

describe('errores de red', () => {
  it('traduce «fetch failed» a la causa real', () => {
    expect(describeFetchError(netError('ENOTFOUND'), 'https://mtgjson.com/api/v5/x.gz')).toBe(
      'no se pudo conectar con mtgjson.com: no se encuentra el servidor (DNS) [ENOTFOUND]',
    );
    expect(
      describeFetchError(netError('SELF_SIGNED_CERT_IN_CHAIN'), 'https://mtgjson.com/a'),
    ).toContain('antivirus');
    expect(describeFetchError(new TypeError('fetch failed'), 'https://a.b/c')).toBe(
      'no se pudo conectar con a.b: fetch failed',
    );
  });

  it('reintenta una vez si falla la red y luego explica el error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-net-'));
    let calls = 0;
    const flaky = (async () => {
      calls++;
      if (calls === 1) throw netError('ECONNRESET');
      return new Response('ok');
    }) as unknown as typeof fetch;
    await downloadFile('https://mtgjson.com/a', join(dir, 'a'), flaky);
    expect(calls).toBe(2);
    expect(readFileSync(join(dir, 'a'), 'utf8')).toBe('ok');

    const down = (async () => {
      throw netError('ETIMEDOUT');
    }) as unknown as typeof fetch;
    await expect(downloadFile('https://mtgjson.com/b', join(dir, 'b'), down)).rejects.toThrow(
      'no se pudo conectar con mtgjson.com: tiempo de conexión agotado [ETIMEDOUT]',
    );
  }, 10_000);
});
