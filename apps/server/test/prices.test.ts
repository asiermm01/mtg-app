import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import { computeD1 } from '../src/prices/compute.js';
import { parseEcbXml } from '../src/prices/fx.js';
import { parseCsvLine } from '../src/prices/mtgjson.js';
import { getCardPrices, getPriceStatus, unpricedReport } from '../src/prices/query.js';
import { shouldKeepPrices } from '../src/prices/store.js';
import { syncPrices } from '../src/prices/sync.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));

let db: Db;
let ids: Record<string, { id: string; cardmarketId: number }>;

function card(set: string, number: string) {
  const c = getCardBySetNumber(db, set, number);
  if (!c) throw new Error(`Falta la carta ${set} ${number}`);
  const row = db.prepare('SELECT cardmarket_id FROM cards WHERE id = ?').get(c.id) as {
    cardmarket_id: number;
  };
  return { id: c.id, cardmarketId: row.cardmarket_id };
}

// Datos de prueba: Lightning Bolt (normal y foil), Sol Ring (etched), Island (barata) y un uuid sin carta.
function sources() {
  const bolt = ids.bolt;
  const sol = ids.sol;
  const island = ids.island;
  const identifiers = [
    'cardKingdomId,"name, with comma",scryfallId,uuid',
    `1,"Lightning ""Bolt""",${bolt?.id},uuid-bolt`,
    `2,Sol Ring,${sol?.id},uuid-sol`,
    `3,Island,${island?.id},uuid-island`,
    '4,Desconocida,00000000-0000-0000-0000-000000000000,uuid-desconocida',
  ].join('\n');
  const today = {
    meta: { date: '2026-12-09' },
    data: {
      'uuid-bolt': {
        paper: {
          cardmarket: {
            currency: 'EUR',
            retail: { normal: { '2026-12-09': 1.5 }, foil: { '2026-12-09': 4 } },
          },
          tcgplayer: {
            currency: 'USD',
            retail: { normal: { '2026-12-09': 2 } },
            buylist: { normal: { '2026-12-09': 1 } },
          },
          cardkingdom: {
            currency: 'USD',
            retail: { normal: { '2026-12-09': 2.5 } },
            buylist: { normal: { '2026-12-09': 1.2 } },
          },
        },
        mtgo: { cardhoarder: { currency: 'TIX', retail: { normal: { '2026-12-09': 0.1 } } } },
      },
      'uuid-sol': {
        paper: { tcgplayer: { currency: 'USD', retail: { etched: { '2026-12-09': 10 } } } },
      },
      'uuid-island': {
        paper: { cardmarket: { currency: 'EUR', retail: { normal: { '2026-12-09': 0.05 } } } },
      },
      'uuid-desconocida': {
        paper: { cardmarket: { currency: 'EUR', retail: { normal: { '2026-12-09': 9 } } } },
      },
    },
  };
  const all = {
    meta: {},
    data: {
      'uuid-bolt': {
        paper: {
          cardmarket: {
            currency: 'EUR',
            retail: { normal: { '2026-12-07': 1.2, '2026-12-08': 1.3, '2026-12-09': 1.5 } },
          },
          tcgplayer: { currency: 'USD', retail: { normal: { '2026-12-07': 2, '2026-12-08': 2 } } },
        },
      },
    },
  };
  const guide = {
    version: 1,
    createdAt: '2026-12-10T03:00:00+0100',
    priceGuides: [
      {
        idProduct: bolt?.cardmarketId,
        idCategory: 1,
        avg: 1.75,
        low: 1.1,
        trend: 1.8,
        avg1: 1.9,
        avg7: 1.7,
        avg30: 1.6,
        'avg-foil': 4.2,
        'low-foil': 3.5,
        'trend-foil': 4.5,
        'avg1-foil': null,
        'avg7-foil': 4.4,
        'avg30-foil': 4.3,
      },
      { idProduct: 999999999, idCategory: 1, trend: 5 },
    ],
  };
  const ecb = `<?xml version="1.0"?><gesmes:Envelope><Cube>
    <Cube time="2026-12-09"><Cube currency="USD" rate="1.25"/><Cube currency="JPY" rate="160.1"/></Cube>
    <Cube time="2026-12-08"><Cube currency="USD" rate="1.0"/></Cube>
    <Cube time="2026-12-07"><Cube currency="USD" rate="1.0"/></Cube>
  </Cube></gesmes:Envelope>`;
  return {
    'cardIdentifiers.csv.gz': gzipSync(identifiers),
    'AllPricesToday.json.gz': gzipSync(JSON.stringify(today)),
    'AllPrices.json.gz': gzipSync(JSON.stringify(all)),
    'price_guide_1.json': Buffer.from(JSON.stringify(guide)),
    'eurofxref-hist-90d.xml': Buffer.from(ecb),
  };
}

function fakeFetch(offline = false): typeof fetch {
  const files = sources();
  return (async (url: string | URL) => {
    if (offline) throw new Error('Sin conexión');
    const name = Object.keys(files).find((f) => String(url).endsWith(f));
    if (!name) return new Response('no encontrado', { status: 404 });
    return new Response(files[name as keyof typeof files]);
  }) as typeof fetch;
}

let dataDir: string;

beforeEach(async () => {
  db = openDatabase(':memory:');
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  ids = { bolt: card('2xm', '117'), sol: card('c21', '263'), island: card('neo', '294') };
  dataDir = mkdtempSync(join(tmpdir(), 'mtg-precios-'));
});

describe('utilidades', () => {
  it('lee los tipos de cambio del BCE', () => {
    const rates = parseEcbXml(sources()['eurofxref-hist-90d.xml'].toString());
    expect(rates).toEqual([
      { date: '2026-12-09', usdPerEur: 1.25 },
      { date: '2026-12-08', usdPerEur: 1 },
      { date: '2026-12-07', usdPerEur: 1 },
    ]);
  });

  it('separa líneas CSV con comillas y comas', () => {
    expect(parseCsvLine('a,"b, c","d ""e"""')).toEqual(['a', 'b, c', 'd "e"']);
  });

  it('D1: prefiere la guía de Cardmarket y excluye los precios de recompra', () => {
    const d1 = computeD1(
      [
        { sourceId: 'cardmarket_guide', priceType: 'trend', amountCents: 180, currency: 'EUR' },
        { sourceId: 'mtgjson_cardmarket', priceType: 'retail', amountCents: 150, currency: 'EUR' },
        { sourceId: 'mtgjson_tcgplayer', priceType: 'retail', amountCents: 200, currency: 'USD' },
        { sourceId: 'mtgjson_tcgplayer', priceType: 'buylist', amountCents: 100, currency: 'USD' },
      ],
      1.25,
      { cardmarket_guide: 1, mtgjson_tcgplayer: 1 },
    );
    expect(d1.cardmarketCents).toBe(180);
    expect(d1.platformAvgCents).toBe(170); // (180 + 200 / 1,25) / 2
  });

  it('D1: sin tipo de cambio, la media solo usa precios en euros', () => {
    const d1 = computeD1(
      [
        { sourceId: 'mtgjson_cardmarket', priceType: 'retail', amountCents: 150, currency: 'EUR' },
        { sourceId: 'mtgjson_tcgplayer', priceType: 'retail', amountCents: 200, currency: 'USD' },
      ],
      null,
      {},
    );
    expect(d1).toMatchObject({ cardmarketCents: 150, platformAvgCents: 150 });
  });
});

describe('sincronización de precios', () => {
  it('combina las fuentes y calcula los dos precios de D1 por acabado', async () => {
    const report = await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    expect(report.warnings).toEqual([]);
    expect(report.asOfDate).toBe('2026-12-10');
    expect(report.mtgjson).toMatchObject({ uuids: 4, unmapped: 1 });
    expect(report.cardmarket).toMatchObject({ unmatchedProducts: 1 });

    const bolt = getCardPrices(db, ids.bolt?.id ?? '');
    const normal = bolt.finishes.find((f) => f.finish === 'nonfoil');
    expect(normal?.cardmarketCents).toBe(180); // tendencia de la guía, no los 1,50 de MTGJSON
    // Media: Cardmarket 1,80 € + TCGplayer 2 $ / 1,25 + Card Kingdom 2,50 $ / 1,25 = (180 + 160 + 200) / 3
    expect(normal?.platformAvgCents).toBe(180);
    expect(
      normal?.sources.find((s) => s.priceType === 'buylist' && s.sourceId === 'mtgjson_cardkingdom')
        ?.eurCents,
    ).toBe(96);

    const foil = bolt.finishes.find((f) => f.finish === 'foil');
    expect(foil).toMatchObject({ cardmarketCents: 450, platformAvgCents: 450 });
  });

  it('mapea los precios etched a su acabado', async () => {
    await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    const sol = getCardPrices(db, ids.sol?.id ?? '');
    expect(sol.finishes.map((f) => f.finish)).toEqual(['etched']);
    expect(sol.finishes[0]).toMatchObject({ cardmarketCents: null, platformAvgCents: 800 });
  });

  it('ignora los precios de MTGO', async () => {
    await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    const sources = db
      .prepare("SELECT count(*) AS n FROM price_latest WHERE currency = 'TIX'")
      .get() as {
      n: number;
    };
    expect(sources.n).toBe(0);
  });

  it('D8: no guarda precios de cartas por debajo de 1 € salvo que las siga', async () => {
    const report = await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    expect(report.day?.dropped).toBe(1); // Island normal, 0,05 €
    expect(getCardPrices(db, ids.island?.id ?? '').finishes).toEqual([]);

    db.prepare(
      "INSERT INTO collection_items (card_id, quantity, finish, created_at, updated_at) VALUES (?, 4, 'nonfoil', 'x', 'x')",
    ).run(ids.island?.id);
    await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    const island = getCardPrices(db, ids.island?.id ?? '').finishes[0];
    expect(island?.cardmarketCents).toBe(5);
    expect(island?.history).toEqual([
      { date: '2026-12-10', cardmarketCents: 5, platformAvgCents: 5 },
    ]);
  });

  it('D8: decide con el precio de Cardmarket y, si no hay, con la media', () => {
    const ctx = { weights: {}, tracked: new Set(['seguida']), minCents: 100, keyOf: () => 0 };
    expect(shouldKeepPrices(ctx, 'x', 50, 150)).toBe(false);
    expect(shouldKeepPrices(ctx, 'x', 100, 20)).toBe(true);
    expect(shouldKeepPrices(ctx, 'x', null, 150)).toBe(true);
    expect(shouldKeepPrices(ctx, 'x', null, null)).toBe(false);
    expect(shouldKeepPrices(ctx, 'seguida', 5, 5)).toBe(true);
  });

  it('carga el historial inicial sin sobrescribir el día actual', async () => {
    const report = await syncPrices({ db, dataDir, fetchImpl: fakeFetch(), backfill: true });
    expect(report.backfill).toMatchObject({ days: 3 });
    const history = getCardPrices(db, ids.bolt?.id ?? '').finishes.find(
      (f) => f.finish === 'nonfoil',
    )?.history;
    expect(history).toEqual([
      { date: '2026-12-07', cardmarketCents: 120, platformAvgCents: 160 },
      { date: '2026-12-08', cardmarketCents: 130, platformAvgCents: 165 },
      { date: '2026-12-09', cardmarketCents: 150, platformAvgCents: 150 },
      { date: '2026-12-10', cardmarketCents: 180, platformAvgCents: 180 },
    ]);
    expect(getPriceStatus(db).history).toMatchObject({
      days: 4,
      from: '2026-12-07',
      to: '2026-12-10',
    });
  });

  it('sin conexión usa la última copia guardada', async () => {
    await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    const report = await syncPrices({ db, dataDir, fetchImpl: fakeFetch(true) });
    expect(report.status).toBe('done');
    expect(report.cardmarket?.fromCache).toBe(true);
    expect(report.mtgjson?.fromCache).toBe(true);
    expect(report.warnings.length).toBeGreaterThan(0);
    expect(getCardPrices(db, ids.bolt?.id ?? '').finishes[0]?.cardmarketCents).toBe(180);
  });

  it('D9: descarga siempre que se pide, sin saltarse peticiones recientes', async () => {
    await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    const again = await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    expect(again.status).toBe('done');
    expect(again.cardmarket?.fromCache).toBe(false);
  });

  it('se niega a sincronizar sin catálogo', async () => {
    const empty = openDatabase(':memory:');
    runMigrations(empty);
    await expect(syncPrices({ db: empty, dataDir, fetchImpl: fakeFetch() })).rejects.toThrow(
      /catálogo/,
    );
    empty.close();
  });
});

describe('informe de cartas sin precio (D5)', () => {
  it('lista las cartas de la colección sin precio para su acabado', async () => {
    await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    const goblin = card('zen', '126');
    const insert = db.prepare(
      "INSERT INTO collection_items (card_id, quantity, finish, created_at, updated_at) VALUES (?, 1, ?, 'x', 'x')",
    );
    insert.run(goblin.id, 'nonfoil');
    insert.run(ids.bolt?.id, 'nonfoil');
    insert.run(ids.bolt?.id, 'etched'); // Bolt no tiene precio etched

    const report = unpricedReport(db);
    expect(report.collection.items).toBe(3);
    expect(report.collection.unpriced.map((u) => `${u.name}|${u.finish}`)).toEqual([
      'Goblin Guide|nonfoil',
      'Lightning Bolt|etched',
    ]);
  });
});

describe('API de precios', () => {
  it('devuelve los precios de una carta y el estado', async () => {
    await syncPrices({ db, dataDir, fetchImpl: fakeFetch() });
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const prices = await app.inject({ method: 'GET', url: `/api/cards/${ids.bolt?.id}/prices` });
    expect(prices.statusCode).toBe(200);
    expect(prices.json().finishes[0].cardmarketCents).toBe(180);

    const status = await app.inject({ method: 'GET', url: '/api/prices/status' });
    expect(status.json()).toMatchObject({ running: false, asOfDate: '2026-12-10' });

    const missing = await app.inject({ method: 'GET', url: '/api/cards/no-existe/prices' });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });
});
