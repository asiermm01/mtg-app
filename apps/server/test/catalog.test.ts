import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { normalizeName } from '../src/catalog/normalize.js';
import { getCardBySetNumber, getPrintings, searchCardNames } from '../src/catalog/search.js';
import { fetchBulkInfo, getCatalogStatus, syncCatalog } from '../src/catalog/sync.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));

let db: Db;

beforeAll(async () => {
  db = openDatabase(':memory:');
  runMigrations(db);
  await importScryfallFile(db, FIXTURE);
});

afterAll(() => db.close());

const top = (q: string) => searchCardNames(db, q, 5)[0]?.name;

describe('normalizeName', () => {
  it('quita tildes, signos y expande ligaduras', () => {
    expect(normalizeName('Æther Vial')).toBe('aether vial');
    expect(normalizeName("Lim-Dûl's Vault")).toBe('lim dul s vault');
    expect(normalizeName('  SOL-RING ')).toBe('sol ring');
  });
});

describe('importación', () => {
  it('importa las cartas válidas e ignora las que no se pueden identificar', async () => {
    const other = openDatabase(':memory:');
    runMigrations(other);
    const stats = await importScryfallFile(other, FIXTURE);
    expect(stats.read).toBe(26);
    expect(stats.imported).toBe(25);
    expect(stats.skipped).toBe(1);
    other.close();
  });

  it('es idempotente y conserva el mtgjson_uuid al reimportar', async () => {
    const bolt = getCardBySetNumber(db, '2xm', '117');
    db.prepare('UPDATE cards SET mtgjson_uuid = ? WHERE id = ?').run('uuid-mtgjson', bolt?.id);
    await importScryfallFile(db, FIXTURE);
    const count = db.prepare('SELECT count(*) AS n FROM cards').get() as { n: number };
    expect(count.n).toBe(25);
    const row = db.prepare('SELECT mtgjson_uuid FROM cards WHERE id = ?').get(bolt?.id) as {
      mtgjson_uuid: string;
    };
    expect(row.mtgjson_uuid).toBe('uuid-mtgjson');
  });

  it('toma el oracle_id de las caras en las cartas reversibles', () => {
    const reversible = getCardBySetNumber(db, 'sld', '1520');
    const original = getCardBySetNumber(db, 'tmp', '80');
    expect(reversible?.oracleId).toBe(original?.oracleId);
  });

  it('guarda las imágenes de las dos caras de una carta transformable', () => {
    const delver = getCardBySetNumber(db, 'isd', '51');
    expect(delver?.imageUris).toMatchObject({
      front: expect.any(Object),
      back: expect.any(Object),
    });
  });
});

// 20 casos difíciles de identificación (criterio de APP-03).
describe('identificación de cartas', () => {
  const cases: Array<[string, string]> = [
    ['lightning bolt', 'Lightning Bolt'],
    ['lightnig bolt', 'Lightning Bolt'],
    ['litning bolt', 'Lightning Bolt'],
    ['LIGHTNING-BOLT', 'Lightning Bolt'],
    ['jace mind sculptor', 'Jace, the Mind Sculptor'],
    ['delver', 'Delver of Secrets // Insectile Aberration'],
    ['insectile aberration', 'Delver of Secrets // Insectile Aberration'],
    ['fire ice', 'Fire // Ice'],
    ['sword of fire and ice', 'Sword of Fire and Ice'],
    ['bonecrusher', 'Bonecrusher Giant // Stomp'],
    ['stomp', 'Bonecrusher Giant // Stomp'],
    ['aether vial', 'Æther Vial'],
    ['lim dul vault', "Lim-Dûl's Vault"],
    ['etali conqueror', 'Etali, Primal Conqueror // Etali, Primal Sickness'],
    ['goblin guide', 'Goblin Guide'],
    ['thoughtsieze', 'Thoughtseize'],
    ['counterspel', 'Counterspell'],
    ['so', 'Sol Ring'],
  ];

  it.each(cases)('«%s» → %s', (query, expected) => {
    expect(top(query)).toBe(expected);
  });

  it('«etali» pone todas las cartas de Etali antes que Retaliate (caso real)', () => {
    const names = searchCardNames(db, 'etali', 10).map((r) => r.name);
    const retaliate = names.indexOf('Retaliate');
    for (const etali of [
      'Etali, Primal Conqueror // Etali, Primal Sickness',
      "Etali's Favor",
      'Etali, Primal Storm',
    ]) {
      expect(names.indexOf(etali)).toBeGreaterThanOrEqual(0);
      if (retaliate >= 0) expect(names.indexOf(etali)).toBeLessThan(retaliate);
    }
  });

  it('no confunde una carta con su versión de serie de arte', () => {
    const results = searchCardNames(db, 'lightning bolt', 5);
    expect(results[0]?.kind).toBe('card');
    const art = results.find((r) => r.kind === 'art_series');
    if (art) expect(art.score).toBeLessThan(results[0]?.score ?? 0);
  });

  it('no devuelve nada ante una consulta sin sentido', () => {
    expect(searchCardNames(db, 'zzqxwv')).toEqual([]);
  });
});

describe('búsqueda por edición y número', () => {
  it('encuentra números con símbolos y sufijos', () => {
    expect(getCardBySetNumber(db, 'war', '97★')?.name).toBe('Liliana, Dreadhorde General');
    expect(getCardBySetNumber(db, 'pdom', '91p')?.name).toBe('Brainstorm');
  });

  it('devuelve la impresión en otro idioma si no existe en inglés', () => {
    expect(getCardBySetNumber(db, 'WAR', '97★')?.lang).toBe('ja');
  });

  it('lista las impresiones de la más reciente a la más antigua', () => {
    const bolt = getCardBySetNumber(db, 'm11', '149');
    const printings = getPrintings(db, bolt?.oracleId ?? '');
    expect(printings.map((p) => p.setCode)).toEqual(['2xm', 'm11']);
  });
});

describe('rendimiento', () => {
  it('busca en menos de 100 ms con 30.000 nombres', () => {
    const big = openDatabase(':memory:');
    runMigrations(big);
    const words = [
      'shadow',
      'flame',
      'storm',
      'goblin',
      'angel',
      'sword',
      'vault',
      'dragon',
      'spirit',
      'knight',
      'bolt',
      'serpent',
      'tide',
      'grave',
      'oath',
      'crown',
    ];
    const insert = big.prepare(
      "INSERT INTO card_names (oracle_id, name, norm_name, kind) VALUES (?, ?, ?, 'card')",
    );
    big.transaction(() => {
      for (let i = 0; i < 30_000; i++) {
        const name = `${words[i % 16]} ${words[(i * 7) % 16]} of the ${words[(i * 3) % 16]} ${i}`;
        insert.run(`o${i}`, name, normalizeName(name));
      }
      big.exec("INSERT INTO card_names_fts(card_names_fts) VALUES ('rebuild')");
    })();

    const queries = [
      'shadw flame',
      'goblin knigt',
      'dragon of the oath',
      'storm sword',
      'angle vault',
    ];
    const started = performance.now();
    for (let round = 0; round < 4; round++) {
      for (const q of queries) searchCardNames(big, q);
    }
    const avg = (performance.now() - started) / (queries.length * 4);
    big.close();
    expect(avg).toBeLessThan(100);
  });
});

describe('sincronización con Scryfall', () => {
  it('descarga, importa y no repite si la versión no ha cambiado', async () => {
    const { readFileSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dataDir = mkdtempSync(join(tmpdir(), 'mtg-'));
    const fixture = readFileSync(FIXTURE);
    const calls: string[] = [];
    const fakeFetch = (async (url: string | URL) => {
      calls.push(String(url));
      if (String(url).includes('api.scryfall.com/bulk-data')) {
        return Response.json({
          type: 'default_cards',
          download_uri: 'https://data.scryfall.io/default-cards/test.json',
          updated_at: '2026-12-10T10:00:00Z',
          size: fixture.length,
        });
      }
      return new Response(fixture);
    }) as typeof fetch;

    const local = openDatabase(':memory:');
    runMigrations(local);
    const first = await syncCatalog({ db: local, dataDir, fetchImpl: fakeFetch });
    expect(first.status).toBe('imported');
    expect(getCatalogStatus(local).cards).toBe(25);

    const second = await syncCatalog({ db: local, dataDir, fetchImpl: fakeFetch });
    expect(second.status).toBe('skipped_recent');

    const forced = await syncCatalog({ db: local, dataDir, fetchImpl: fakeFetch, force: true });
    expect(forced.status).toBe('imported');
    expect(calls.filter((c) => c.includes('data.scryfall.io'))).toHaveLength(2);
    local.close();
  });
});

describe('índice de Scryfall', () => {
  const respond = (routes: Record<string, unknown>) =>
    (async (url: string | URL) => {
      const body = routes[String(url)];
      return body === undefined ? new Response('no', { status: 404 }) : Response.json(body);
    }) as typeof fetch;

  it('usa download_uri del objeto directo', async () => {
    const info = await fetchBulkInfo(
      respond({
        'https://api.scryfall.com/bulk-data/default-cards': {
          object: 'bulk_data',
          type: 'default_cards',
          download_uri: 'https://data.scryfall.io/default-cards/a.json',
          updated_at: '2026-12-13T10:00:00Z',
        },
      }),
    );
    expect(info.download_uri).toBe('https://data.scryfall.io/default-cards/a.json');
  });

  it('si falta download_uri, usa permalink_uri o la lista de /bulk-data', async () => {
    expect(
      (
        await fetchBulkInfo(
          respond({
            'https://api.scryfall.com/bulk-data/default-cards': {
              type: 'default_cards',
              permalink_uri: 'https://api.scryfall.com/bulk-data/default-cards/download',
            },
          }),
        )
      ).download_uri,
    ).toBe('https://api.scryfall.com/bulk-data/default-cards/download');
    const viaList = await fetchBulkInfo(
      respond({
        'https://api.scryfall.com/bulk-data/default-cards': {
          object: 'bulk_data',
          type: 'default_cards',
        },
        'https://api.scryfall.com/bulk-data': {
          object: 'list',
          data: [
            { type: 'oracle_cards', download_uri: 'https://data.scryfall.io/oracle.json' },
            {
              type: 'default_cards',
              download_uri: 'https://data.scryfall.io/default.json',
              updated_at: 'x',
            },
          ],
        },
      }),
    );
    expect(viaList.download_uri).toBe('https://data.scryfall.io/default.json');
  });

  it('acepta jsonl_download_uri (formato de Scryfall desde 2026) e importa JSON Lines, con o sin gzip', async () => {
    const { readFileSync, mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { gzipSync } = await import('node:zlib');
    // Los campos exactos que devolvió Scryfall el 13/12/2026.
    const bulk = {
      object: 'bulk_data',
      id: 'e2ef41e3-5778-4bc2-af3f-78eca4dd9c23',
      type: 'default_cards',
      updated_at: '2026-12-13T10:00:00Z',
      uri: 'https://api.scryfall.com/bulk-data/e2ef41e3-5778-4bc2-af3f-78eca4dd9c23',
      name: 'Default Cards',
      description: '…',
      jsonl_download_uri: 'https://data.scryfall.io/default-cards/default-cards-20261213.jsonl',
      compressed_size: 1,
    };
    const cards = JSON.parse(readFileSync(FIXTURE, 'utf8')) as unknown[];
    const jsonl = `${cards.map((c) => JSON.stringify(c)).join('\n')}\n`;
    for (const body of [Buffer.from(jsonl), gzipSync(Buffer.from(jsonl))]) {
      const dataDir = mkdtempSync(join(tmpdir(), 'mtg-'));
      const fakeFetch = (async (url: string | URL) =>
        String(url).includes('api.scryfall.com')
          ? Response.json(bulk)
          : new Response(body)) as typeof fetch;
      const local = openDatabase(':memory:');
      runMigrations(local);
      const r = await syncCatalog({ db: local, dataDir, fetchImpl: fakeFetch });
      expect(r.status).toBe('imported');
      expect(getCatalogStatus(local).cards).toBe(25);
      local.close();
    }
    // Una línea rota da un error con su número.
    const dir = mkdtempSync(join(tmpdir(), 'mtg-'));
    const bad = join(dir, 'bad.jsonl');
    writeFileSync(bad, `${JSON.stringify(cards[0])}\n{roto\n`);
    const local = openDatabase(':memory:');
    runMigrations(local);
    await expect(importScryfallFile(local, bad)).rejects.toThrow(/Línea 2/);
    local.close();
  });

  it('sin URL en ningún sitio, el error dice qué llegó (no «Failed to parse URL from undefined»)', async () => {
    await expect(
      fetchBulkInfo(
        respond({
          'https://api.scryfall.com/bulk-data/default-cards': { object: 'bulk_data', uri: 'x' },
          'https://api.scryfall.com/bulk-data': { object: 'list', data: [] },
        }),
      ),
    ).rejects.toThrow(/Campos recibidos: object, uri; la lista no tiene «default_cards»/);
  });
});

describe('API de cartas', () => {
  it('busca por nombre y devuelve la ficha de la carta', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const search = await app.inject({ method: 'GET', url: '/api/cards/search?q=aether%20vial' });
    expect(search.json().results[0].name).toBe('Æther Vial');

    const byNumber = await app.inject({ method: 'GET', url: '/api/cards/by-number/dst/91' });
    const card = byNumber.json();
    expect(card.name).toBe('Æther Vial');

    const detail = await app.inject({ method: 'GET', url: `/api/cards/${card.id}` });
    expect(detail.statusCode).toBe(200);

    const missing = await app.inject({ method: 'GET', url: '/api/cards/no-existe' });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });
});
