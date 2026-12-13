import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { addItem } from '../src/collection/service.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import {
  createListing,
  hintFor,
  type LotUnit,
  markSold,
  proposeLots,
  saveChoice,
  sellableOverview,
  sigOf,
  strongCsv,
  suggestedPrice,
} from '../src/sellable/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt2xm: string;
let boltM11: string;
let helix: string;
let ring: string;

function id(set: string, n: string): string {
  return getCardBySetNumber(db, set, n)?.id ?? '';
}

function price(cardId: string, finish: 0 | 1, day: number, cm: number) {
  const key = (
    db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(cardId) as { key: number }
  ).key;
  db.prepare('INSERT OR REPLACE INTO price_history VALUES (?, ?, ?, ?, ?)').run(
    key,
    finish,
    day,
    cm,
    cm,
  );
}

const units = () =>
  (
    db.prepare('SELECT COALESCE(SUM(quantity), 0) AS n FROM collection_items').get() as {
      n: number;
    }
  ).n;

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-sell-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt2xm = id('2xm', '117');
  boltM11 = id('m11', '149');
  helix = id('rav', '213');
  ring = id('c21', '263');
  // Bolt: 2XM normal 2 €, 2XM foil 8 €, M11 normal 1 €. Helix 0,50 €. Sol Ring 1,20 €.
  price(bolt2xm, 0, 20000, 220);
  price(bolt2xm, 0, 20030, 200);
  price(bolt2xm, 1, 20030, 800);
  price(boltM11, 0, 20030, 100);
  price(helix, 0, 20030, 50);
  price(ring, 0, 20030, 120);
});

describe('agrupación por carta (oracle_id)', () => {
  it('junta ediciones, acabados e idiomas; una sola unidad no es vendible', () => {
    addItem(db, { cardId: bolt2xm, quantity: 1, finish: 'nonfoil' });
    expect(sellableOverview(db).pending).toHaveLength(0);
    addItem(db, { cardId: bolt2xm, quantity: 1, finish: 'foil', language: 'ja' });
    addItem(db, { cardId: boltM11, quantity: 1, finish: 'nonfoil' });
    const o = sellableOverview(db);
    // Hay una copia de 8 € (≥ 3 €): la carta espera a que elija qué conservar.
    expect(o.pending).toHaveLength(1);
    expect(o.pending[0]).toMatchObject({
      name: 'Lightning Bolt',
      totalUnits: 3,
      maxRefCents: 800,
      reason: 'new',
    });
    expect(o.pending[0]?.copies.map((c) => c.sig)).toContain(
      sigOf({ cardId: bolt2xm, finish: 'foil', language: 'ja', condition: 'NM' }),
    );
    expect(o.strong).toHaveLength(0);
    expect(o.bulk).toHaveLength(0);
  });
});

describe('elección de copias en ventas fuertes', () => {
  it('aparece sin elección, desaparece al elegir y reaparece si entra una copia nueva', () => {
    addItem(db, { cardId: bolt2xm, quantity: 2, finish: 'foil' });
    addItem(db, { cardId: bolt2xm, quantity: 1, finish: 'nonfoil' });
    const oracle = sellableOverview(db).pending[0]?.oracleId as string;
    const foil = sigOf({ cardId: bolt2xm, finish: 'foil', language: 'en', condition: 'NM' });
    const normal = sigOf({ cardId: bolt2xm, finish: 'nonfoil', language: 'en', condition: 'NM' });

    saveChoice(db, oracle, { kept: { [normal]: 1 } });
    let o = sellableOverview(db);
    expect(o.pending).toHaveLength(0);
    expect(o.strong).toHaveLength(1);
    expect(o.strong[0]).toMatchObject({ finish: 'foil', quantity: 2, refCents: 800 });

    addItem(db, { cardId: boltM11, quantity: 1, finish: 'nonfoil' });
    o = sellableOverview(db);
    expect(o.pending[0]).toMatchObject({ reason: 'new_copies', previousKept: { [normal]: 1 } });
    expect(o.strong).toHaveLength(0);

    saveChoice(db, oracle, { kept: { [foil]: 1 } });
    o = sellableOverview(db);
    expect(o.pending).toHaveLength(0);
    // Vendo 1 foil (8 €) a fuertes; la normal (2 €) y la de M11 (1 €) pasan a bulk.
    expect(o.strong.map((s) => [s.finish, s.quantity])).toEqual([['foil', 1]]);
    expect(o.bulk.map((b) => b.refCents).sort()).toEqual([100, 200]);
  });

  it('«No vender» saca la carta de todo', () => {
    addItem(db, { cardId: bolt2xm, quantity: 3, finish: 'foil' });
    const oracle = sellableOverview(db).pending[0]?.oracleId as string;
    saveChoice(db, oracle, { noSell: true });
    const o = sellableOverview(db);
    expect([o.pending.length, o.strong.length, o.bulk.length]).toEqual([0, 0, 0]);
    expect(o.noSell).toEqual([{ oracleId: oracle, name: 'Lightning Bolt' }]);
  });

  it('valida la elección', () => {
    addItem(db, { cardId: bolt2xm, quantity: 2, finish: 'foil' });
    const oracle = sellableOverview(db).pending[0]?.oracleId as string;
    const foil = sigOf({ cardId: bolt2xm, finish: 'foil', language: 'en', condition: 'NM' });
    expect(() => saveChoice(db, oracle, { kept: { [foil]: 3 } })).toThrow(/Solo tienes 2/);
    expect(() => saveChoice(db, oracle, { kept: { 'x|y|z|w': 1 } })).toThrow();
    expect(() => saveChoice(db, 'nada', {})).toThrow();
  });
});

describe('bulk', () => {
  it('conserva automáticamente la copia más barata', () => {
    addItem(db, { cardId: bolt2xm, quantity: 1, finish: 'nonfoil' });
    addItem(db, { cardId: boltM11, quantity: 2, finish: 'nonfoil' });
    const o = sellableOverview(db);
    expect(o.pending).toHaveLength(0);
    expect(o.bulk.map((b) => [b.setCode, b.quantity])).toEqual([
      ['2xm', 1],
      ['m11', 1],
    ]);
    expect(o.bulkTotals).toEqual({ units: 2, refCents: 300, suggestedCents: 150 });
  });

  it('propone lotes por grupo, del tamaño objetivo, con el resto pequeño sumado al anterior', () => {
    const mk = (
      n: number,
      colors: string[],
      ref: number,
    ): LotUnit & { oracleId: string; colors: string[]; typeLine: string; setName: string } => ({
      sig: `c${n}|nonfoil|en|NM`,
      cardId: `c${n}`,
      name: `Carta ${n}`,
      setCode: 'abc',
      finish: 'nonfoil',
      language: 'en',
      condition: 'NM',
      quantity: 1,
      refCents: ref,
      oracleId: `o${n}`,
      colors,
      typeLine: n % 2 ? 'Creature — Elf' : 'Instant',
      setName: 'ABC',
    });
    const reds = Array.from({ length: 13 }, (_, i) => mk(i, ['R'], 100 + i));
    const blues = Array.from({ length: 3 }, (_, i) => mk(100 + i, ['U'], 50));
    const r = proposeLots([...reds, ...blues], { grouping: 'color', lotSize: 5, lotPctBp: 5000 });
    expect(r.lots.map((l) => l.units)).toEqual([5, 8]);
    expect(r.lots[0]?.title).toBe('Rojas (1/2) · 5 cartas');
    expect(r.lots[0]?.refTotalCents).toBe(112 + 111 + 110 + 109 + 108);
    expect(r.lots[0]?.suggestedCents).toBe(275);
    expect(r.unlotted).toBe(3);
    const byType = proposeLots(reds, { grouping: 'type', lotSize: 50, lotPctBp: 5000 });
    expect(byType.lots.map((l) => l.title).sort()).toEqual([
      'Criaturas · 6 cartas',
      'Instantáneos y conjuros · 7 cartas',
    ]);
    const staples = proposeLots(reds, {
      grouping: 'commander',
      lotSize: 50,
      lotPctBp: 5000,
      ranks: new Map([
        ['o1', 10],
        ['o2', 9000],
      ]),
    });
    expect(staples.lots).toHaveLength(0);
    expect(staples.unlotted).toBe(13);
  });
});

describe('precios y avisos', () => {
  it('precio sugerido, neto tras Cardmarket y pistas de tendencia', () => {
    expect(suggestedPrice(1000, 300)).toBe(970);
    expect(hintFor(-1500)).toBe('sell_soon');
    expect(hintFor(1200)).toBe('can_wait');
    expect(hintFor(200)).toBeNull();
    price(bolt2xm, 1, 20000, 1000);
    addItem(db, { cardId: bolt2xm, quantity: 2, finish: 'foil' });
    const oracle = sellableOverview(db).pending[0]?.oracleId as string;
    saveChoice(db, oracle, { kept: {} });
    const s = sellableOverview(db).strong[0];
    expect(s).toMatchObject({
      quantity: 2,
      suggestedCents: 776,
      change30Bp: -2000,
      hint: 'sell_soon',
    });
    // Cardmarket particular: 5 % de comisión por artículo.
    expect(s?.netUnitCents).toBe(776 - 39);
    const csv = strongCsv(sellableOverview(db).strong);
    expect(csv.split('\n')[0]).toContain('CardmarketId');
    expect(csv).toContain('Lightning Bolt,Double Masters,2XM,117');
    expect(csv).toContain(',NM,X,2,7.76,8.00');
  });
});

describe('publicar y vender', () => {
  it('reserva unidades, resta de la colección solo al confirmar y guarda el historial', () => {
    addItem(db, { cardId: bolt2xm, quantity: 3, finish: 'foil' });
    const oracle = sellableOverview(db).pending[0]?.oracleId as string;
    const foil = sigOf({ cardId: bolt2xm, finish: 'foil', language: 'en', condition: 'NM' });
    saveChoice(db, oracle, { kept: { [foil]: 1 } });
    const item = {
      cardId: bolt2xm,
      finish: 'foil' as const,
      language: 'en',
      condition: 'NM',
      quantity: 2,
    };
    const listing = createListing(db, {
      kind: 'single',
      title: 'Bolt foil',
      platformId: 'cardmarket',
      askCents: 1552,
      items: [item],
    });
    // Publicadas: ya no aparecen como vendibles y no se pueden publicar dos veces.
    expect(sellableOverview(db).strong).toHaveLength(0);
    expect(() =>
      createListing(db, { kind: 'single', title: 'x', items: [{ ...item, quantity: 2 }] }),
    ).toThrow(/libres: 1/);

    expect(() => markSold(db, listing, { soldCents: 1500, confirm: false })).toThrow(/Confirma/);
    expect(units()).toBe(3);
    const r = markSold(db, listing, { soldCents: 1500, confirm: true });
    expect(r).toEqual({ removedUnits: 2, netCents: 1500 - 38 - 38 });
    expect(units()).toBe(1);
    expect(() => markSold(db, listing, { soldCents: 1, confirm: true })).toThrow(
      /ya no está activa/,
    );
    expect(() =>
      db.prepare('UPDATE sale_listings SET sold_cents = 1 WHERE id = ?').run(listing),
    ).toThrow(/no se puede modificar/);
  });

  it('rutas: resumen, elección, CSV y ventas', async () => {
    addItem(db, { cardId: bolt2xm, quantity: 2, finish: 'foil' });
    addItem(db, { cardId: helix, quantity: 3, finish: 'nonfoil' });
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const o = (await app.inject({ url: '/api/sellable?grouping=type' })).json();
    expect(o.grouping).toBe('type');
    expect(o.pending).toHaveLength(1);
    expect(o.bulkTotals.units).toBe(2);
    const put = await app.inject({
      method: 'PUT',
      url: `/api/sellable/choices/${o.pending[0].oracleId}`,
      payload: { kept: {} },
    });
    expect(put.statusCode).toBe(200);
    const csv = await app.inject({ url: '/api/sellable/strong.csv' });
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.split('\n')).toHaveLength(3);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/sales',
      payload: { kind: 'x', items: [] },
    });
    expect(bad.statusCode).toBe(400);
    const lot = await app.inject({
      method: 'POST',
      url: '/api/sales',
      payload: {
        kind: 'lot',
        title: 'Lote rojo',
        platformId: 'local',
        askCents: 50,
        items: [{ cardId: helix, finish: 'nonfoil', language: 'en', condition: 'NM', quantity: 2 }],
      },
    });
    expect(lot.statusCode).toBe(201);
    expect((await app.inject({ url: '/api/sales' })).json().listings[0]).toMatchObject({
      kind: 'lot',
      status: 'listed',
      units: 2,
      refCents: 100,
    });
    await app.close();
  });
});
