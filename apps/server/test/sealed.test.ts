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
import {
  type BoosterModel,
  packExpectedValue,
  seededRandom,
  sheetExpectedValue,
  simulateBoxes,
} from '../src/sealed/model.js';
import {
  boxReport,
  importBoosterConfig,
  listEstimates,
  ranking,
  resolveDueEstimates,
  saveEstimate,
  upsertBox,
} from '../src/sealed/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let dataDir: string;
let bolt: string;
let helix: string;
let ring: string;

function price(cardId: string, finish: 0 | 1, cm: number) {
  const key = (
    db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(cardId) as { key: number }
  ).key;
  db.prepare('INSERT OR REPLACE INTO price_history VALUES (?, ?, 20030, ?, ?)').run(
    key,
    finish,
    cm,
    cm,
  );
}

/** Edición de ejemplo pequeña con el formato de MTGJSON. */
function setFile() {
  return {
    meta: { date: '2026-12-12' },
    data: {
      code: 'TST',
      name: 'Test',
      cards: [
        { uuid: 'u-bolt', identifiers: { scryfallId: bolt } },
        { uuid: 'u-helix', identifiers: { scryfallId: helix } },
        { uuid: 'u-ring', identifiers: { scryfallId: ring } },
      ],
      booster: {
        play: {
          boostersTotalWeight: 4,
          boosters: [
            { contents: { common: 2, rare: 1 }, weight: 3 },
            { contents: { common: 2, foil: 1 }, weight: 1 },
          ],
          sheets: {
            common: { cards: { 'u-helix': 3, 'u-bolt': 1 }, totalWeight: 4, foil: false },
            rare: { cards: { 'u-ring': 1, 'u-desconocida': 1 }, totalWeight: 2, foil: false },
            foil: { cards: { 'u-bolt': 1 }, totalWeight: 1, foil: true },
          },
        },
      },
    },
  };
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'mtg-sealed-'));
  db = openDatabase(join(dataDir, 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
  helix = getCardBySetNumber(db, 'rav', '213')?.id ?? '';
  ring = getCardBySetNumber(db, 'c21', '263')?.id ?? '';
  price(bolt, 0, 200); // 2 € → neto 1,84 € (3 % menos y 5 % de comisión de Cardmarket)
  price(bolt, 1, 800); // foil 8 € → neto 7,37 €
  price(helix, 0, 50); // < 1 €: bulk (0 €)
  price(ring, 0, 240); // 2,40 € → 2,33 − 0,12 = 2,21 €
});

describe('modelo', () => {
  const model: BoosterModel = {
    packs: [
      { contents: { a: 2, b: 1 }, weight: 3 },
      { contents: { a: 2, c: 1 }, weight: 1 },
    ],
    sheets: {
      a: {
        foil: false,
        allowDuplicates: false,
        fixed: false,
        cards: [
          { key: 'x', weight: 3, valueCents: 0 },
          { key: 'y', weight: 1, valueCents: 100 },
        ],
      },
      b: {
        foil: false,
        allowDuplicates: false,
        fixed: false,
        cards: [{ key: 'z', weight: 1, valueCents: 200 }],
      },
      c: {
        foil: true,
        allowDuplicates: false,
        fixed: true,
        cards: [{ key: 'w', weight: 2, valueCents: 50 }],
      },
    },
  };

  it('valor esperado por hoja y por sobre', () => {
    expect(sheetExpectedValue(model.sheets.a as never)).toBe(25);
    expect(sheetExpectedValue(model.sheets.c as never)).toBe(100); // fija: 2 copias × 50
    // 0,75 × (2×25 + 200) + 0,25 × (2×25 + 100)
    expect(packExpectedValue(model)).toBe(0.75 * 250 + 0.25 * 150);
  });

  it('simulación reproducible con semilla y cercana al valor esperado', () => {
    const a = simulateBoxes(model, {
      packsPerBox: 36,
      boxes: 10_000,
      seed: 7,
      boxPriceCents: 8000,
    });
    const b = simulateBoxes(model, {
      packsPerBox: 36,
      boxes: 10_000,
      seed: 7,
      boxPriceCents: 8000,
    });
    expect(a).toEqual({ ...b, ms: a.ms });
    expect(Math.abs(a.meanCents - 36 * 225) / (36 * 225)).toBeLessThan(0.01);
    expect(a.p10Cents).toBeLessThanOrEqual(a.medianCents);
    expect(a.medianCents).toBeLessThanOrEqual(a.p90Cents);
    expect(a.pProfit).toBeGreaterThan(0.5);
    const r = seededRandom(1);
    expect([r(), r()]).toEqual([seededRandom(1)(), expect.any(Number)]);
  });

  it('10.000 cajas de un sobre realista en menos de 5 s', () => {
    const big = (n: number, v: number) =>
      Array.from({ length: n }, (_, i) => ({
        key: `k${n}-${i}`,
        weight: 1 + (i % 3),
        valueCents: (i * v) % 997,
      }));
    const real: BoosterModel = {
      packs: [
        { contents: { common: 7, uncommon: 3, rare: 1, wild: 2, foil: 1 }, weight: 7 },
        { contents: { common: 6, uncommon: 3, mythic: 1, wild: 2, foil: 1, list: 1 }, weight: 1 },
      ],
      sheets: {
        common: { foil: false, allowDuplicates: false, fixed: false, cards: big(100, 3) },
        uncommon: { foil: false, allowDuplicates: false, fixed: false, cards: big(80, 7) },
        rare: { foil: false, allowDuplicates: false, fixed: false, cards: big(60, 50) },
        mythic: { foil: false, allowDuplicates: false, fixed: false, cards: big(20, 300) },
        wild: { foil: false, allowDuplicates: true, fixed: false, cards: big(270, 11) },
        foil: { foil: true, allowDuplicates: false, fixed: false, cards: big(270, 13) },
        list: { foil: false, allowDuplicates: false, fixed: false, cards: big(300, 17) },
      },
    };
    const t = Date.now();
    const r = simulateBoxes(real, {
      packsPerBox: 36,
      boxes: 10_000,
      seed: 3,
      boxPriceCents: 10_000,
    });
    expect(Date.now() - t).toBeLessThan(5000);
    expect(r.boxes).toBe(10_000);
  });
});

describe('caja de una edición de ejemplo', () => {
  it('importa la configuración, valora con precios netos y guarda estimaciones', () => {
    const imp = importBoosterConfig(db, setFile(), { source: 'test' });
    expect(imp).toMatchObject({ setCode: 'tst', boosters: ['play'], cards: 5, unmatched: 1 });
    expect(() => upsertBox(db, { setCode: 'tst', boosterName: 'play', priceCents: 9000 })).toThrow(
      /fuente/,
    );
    const id = upsertBox(db, {
      setCode: 'TST',
      boosterName: 'play',
      packsPerBox: 10,
      priceCents: 4000,
      priceSource: 'Tienda X',
    });
    const r = boxReport(db, id, { boxes: 10_000 });
    // Hoja común: (3×0 + 1×184)/4 = 46. Rara: (221 + 0)/2 = 110,5. Foil: 737.
    // Sobre: 0,75 × (92 + 110,5) + 0,25 × (92 + 737) = 151,875 + 207,25 = 359,125.
    expect(r.evPackCents).toBe(359);
    expect(r.evBoxCents).toBe(3591);
    expect(Math.abs(r.simulation.meanCents - 3591)).toBeLessThan(40);
    expect(r.simulation.pProfit).toBeGreaterThan(0);
    expect(r.simulation.pProfit).toBeLessThan(0.5);
    expect(r.topCards[0]).toMatchObject({
      name: 'Lightning Bolt',
      finish: 'foil',
      contributionCents: 1843,
    });
    expect(r.unmatchedShare).toBeGreaterThan(0);
    expect(r.warnings.join(' ')).toContain('catálogo');

    // Sin carta de bulk: sube si cuento 0,10 € por carta de bulk.
    expect(boxReport(db, id, { bulkCardCents: 10, boxes: 200 }).evBoxCents).toBeGreaterThan(
      r.evBoxCents,
    );

    // Precio nuevo: guarda historial.
    upsertBox(
      db,
      {
        setCode: 'tst',
        boosterName: 'play',
        packsPerBox: 10,
        priceCents: 3000,
        priceSource: 'Cardmarket',
      },
      new Date(Date.now() + 1000),
    );
    expect(ranking(db)[0]).toMatchObject({ boxId: id, priceCents: 3000 });

    const est = saveEstimate(db, id, 2, { boxes: 500 }, new Date('2026-01-01T00:00:00Z'));
    expect(() =>
      db.prepare('UPDATE sealed_estimates SET ev_cents = 1 WHERE id = ?').run(est),
    ).toThrow(/no se puede modificar/);
    expect(resolveDueEstimates(db, new Date('2026-02-01T00:00:00Z'))).toBe(1);
    const e = listEstimates(db)[0];
    expect(e).toMatchObject({
      resolvedAt: expect.any(String),
      outcomeEvCents: 3591,
      outcomePriceCents: 3000,
    });
    // Con la caja a 30 € predije beneficio probable (p ≥ 0,5) y el valor esperado (35,91 €) lo supera: acierto.
    expect(listEstimates(db)[0]?.pProfit).toBeGreaterThanOrEqual(0.5);
    expect(e?.hit).toBe(true);
  });

  it('rutas: descarga bajo demanda desde MTGJSON, caja y ficha', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return new Response(gzipSync(Buffer.from(JSON.stringify(setFile()))));
    }) as unknown as typeof fetch;
    const app = await buildApp({
      db,
      config: { ...loadConfig({ DATA_DIR: dataDir }), anthropicApiKey: undefined },
      fetchImpl,
    });
    expect((await app.inject({ url: '/api/sealed' })).json().boosters).toEqual([]);
    expect(calls).toEqual([]); // nada se descarga solo
    const bad = await app.inject({
      method: 'POST',
      url: '/api/sealed/boosters',
      payload: { setCode: 'x/y' },
    });
    expect(bad.statusCode).toBe(400);
    const dl = await app.inject({
      method: 'POST',
      url: '/api/sealed/boosters',
      payload: { setCode: 'tst' },
    });
    expect(dl.json()).toMatchObject({ setCode: 'tst', boosters: ['play'] });
    expect(calls).toEqual(['https://mtgjson.com/api/v5/TST.json.gz']);
    const box = await app.inject({
      method: 'POST',
      url: '/api/sealed/boxes',
      payload: { setCode: 'tst', boosterName: 'play', priceCents: 4000, priceSource: 'Tienda' },
    });
    expect(box.statusCode).toBe(201);
    const report = (
      await app.inject({ url: `/api/sealed/boxes/${box.json().id}?boxes=1000&minSaleCents=300` })
    ).json();
    expect(report.box.packsPerBox).toBe(36);
    expect(report.assumptions).toMatchObject({ minSaleCents: 300, boxes: 1000 });
    const est = await app.inject({
      method: 'POST',
      url: `/api/sealed/boxes/${box.json().id}/estimates`,
      payload: { horizonWeeks: 6, boxes: 500 },
    });
    expect(est.statusCode).toBe(201);
    await app.close();
  });
});
