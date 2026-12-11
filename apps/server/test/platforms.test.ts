import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import {
  compareList,
  createList,
  listPlatforms,
  netIncome,
  PlatformError,
  setListItem,
  updatePlatform,
} from '../src/platforms/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt: string;
let etali: string;

const fees = {
  commissionBp: 0,
  commissionCapCents: null,
  fixedFeeCents: 0,
  paymentFeeBp: 0,
  paymentFixedCents: 0,
  shippingCents: 0,
  taxBp: 0,
};

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-plt-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
  etali = getCardBySetNumber(db, 'mom', '137')?.id ?? '';
});

describe('ingreso neto (casos conocidos)', () => {
  it('Cardmarket particular: 5 % por artículo con tope de 100 €', () => {
    const cm = { ...fees, commissionBp: 500, commissionCapCents: 10_000 };
    expect(netIncome(cm, [1000]).netCents).toBe(950);
    // 3.000 € → 5 % serían 150 €, pero el tope es 100 €.
    expect(netIncome(cm, [300_000])).toMatchObject({ commissionCents: 10_000, netCents: 290_000 });
    expect(netIncome(cm, [1000, 1000]).commissionCents).toBe(100);
  });

  it('TCGplayer: 10,75 % + 2,5 % y 0,30 por pedido', () => {
    const tcg = { ...fees, commissionBp: 1075, paymentFeeBp: 250, paymentFixedCents: 30 };
    // 10 $: 1,08 de comisión + 0,25 + 0,30 de cobro = 8,37
    expect(netIncome(tcg, [1000])).toMatchObject({
      commissionCents: 108,
      paymentFeeCents: 55,
      netCents: 837,
    });
  });

  it('envío e impuestos por pedido, y pedido vacío sin costes', () => {
    const p = { ...fees, shippingCents: 300, taxBp: 1900 };
    expect(netIncome(p, [1300])).toMatchObject({
      shippingCents: 300,
      taxCents: 190,
      netCents: 810,
    });
    expect(netIncome(p, [])).toMatchObject({ netCents: 0, shippingCents: 0 });
    expect(netIncome(p, [100]).taxCents).toBe(0);
  });
});

describe('tabla de plataformas', () => {
  it('viene sembrada con fuente y fecha, se edita y avisa a los 90 días', () => {
    const ps = listPlatforms(db, new Date('2026-12-20T00:00:00Z'));
    expect(ps.map((p) => p.id).sort()).toEqual([
      'cardkingdom_buylist',
      'cardmarket',
      'ebay',
      'local',
      'tcgplayer',
    ]);
    expect(ps.every((p) => p.verifiedAt === '2026-12-11' && !p.stale)).toBe(true);
    expect(listPlatforms(db, new Date('2027-04-01T00:00:00Z')).every((p) => p.stale)).toBe(true);
    expect(ps.find((p) => p.id === 'tcgplayer')?.usableFromSpain).toBe(false);
    updatePlatform(db, 'local', { priceFactorBp: 9000, verifiedAt: '2027-01-01' });
    expect(listPlatforms(db).find((p) => p.id === 'local')?.priceFactorBp).toBe(9000);
    expect(() => updatePlatform(db, 'local', { commissionBp: -1 })).toThrow(PlatformError);
    expect(() => updatePlatform(db, 'local', { verifiedAt: 'ayer' })).toThrow(PlatformError);
  });
});

describe('comparación de listas', () => {
  it('mejor plataforma por carta y para la lista completa', () => {
    const key = (id: string) =>
      (db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(id) as { key: number }).key;
    db.prepare('INSERT INTO price_history VALUES (?, 0, 100, 1000, NULL)').run(key(bolt));
    db.prepare('INSERT INTO price_history VALUES (?, 0, 100, 400000, NULL)').run(key(etali));
    const list = createList(db, 'Venta');
    setListItem(db, list, { cardId: bolt, finish: 'nonfoil', quantity: 2 });
    setListItem(db, list, { cardId: etali, finish: 'nonfoil', quantity: 1 });
    updatePlatform(db, 'ebay', { commissionBp: 1150 });
    const r = compareList(db, list);
    expect(r?.platforms.map((p) => p.id)).not.toContain('tcgplayer');
    const etaliRow = r?.cards.find((c) => c.cardId === etali);
    // 4.000 € en Cardmarket: comisión con tope (100 €) → 3.900 €; local al 80 % → 3.200 €; eBay 11,5 % → 3.540 €.
    expect(etaliRow?.perPlatform.find((p) => p.platformId === 'cardmarket')?.net?.netCents).toBe(
      390_000,
    );
    expect(etaliRow?.bestPlatformId).toBe('cardmarket');
    const totalCm = r?.totals.find((t) => t.platformId === 'cardmarket');
    expect(totalCm?.net.netCents).toBe(390_000 + 1900);
    expect(r?.bestPlatformId).toBe('cardmarket');
    setListItem(db, list, { cardId: bolt, finish: 'nonfoil', quantity: 0 });
    expect(compareList(db, list)?.cards).toHaveLength(1);
  });

  it('API', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const created = await app.inject({
      method: 'POST',
      url: '/api/trade-lists',
      payload: { name: 'L' },
    });
    const { id } = created.json() as { id: number };
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/trade-lists/${id}/items`,
          payload: { cardId: bolt, quantity: 1 },
        })
      ).statusCode,
    ).toBe(200);
    const cmp = (await app.inject({ url: `/api/trade-lists/${id}/compare?all=true` })).json() as {
      platforms: unknown[];
    };
    expect(cmp.platforms).toHaveLength(5);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: '/api/platforms/local',
          payload: { shippingCents: -3 },
        })
      ).statusCode,
    ).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: `/api/trade-lists/${id}` })).statusCode).toBe(
      400,
    );
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/trade-lists/${id}?confirm=true` }))
        .statusCode,
    ).toBe(200);
    await app.close();
  });
});
