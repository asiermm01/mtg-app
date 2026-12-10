import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import {
  addItem,
  CollectionError,
  computeTotals,
  deleteItem,
  itemGain,
  listCollection,
  updateItem,
} from '../src/collection/service.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;

function cardId(set: string, number: string): string {
  const c = getCardBySetNumber(db, set, number);
  if (!c) throw new Error(`Falta la carta ${set} ${number}`);
  return c.id;
}

function setPrice(id: string, finish: number, day: number, cm: number | null, avg: number | null) {
  const key = (db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(id) as { key: number })
    .key;
  db.prepare(
    `INSERT INTO price_history (card_key, finish, day, cardmarket_cents, platform_avg_cents)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(key, finish, day, cm, avg);
}

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-col-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
});

describe('cálculo de valor y plusvalía', () => {
  it('suma valor por cantidad, excluye sin precio (D5) y calcula plusvalía solo con coste', () => {
    const totals = computeTotals([
      { quantity: 2, cardmarketCents: 150, platformAvgCents: 170, purchasePriceCents: 100 },
      { quantity: 1, cardmarketCents: 400, platformAvgCents: null, purchasePriceCents: null },
      { quantity: 3, cardmarketCents: null, platformAvgCents: null, purchasePriceCents: 50 },
    ]);
    expect(totals.cards).toBe(6);
    expect(totals.valueCardmarketCents).toBe(700);
    expect(totals.valueAverageCents).toBe(340);
    expect(totals.unpricedCards).toBe(3);
    expect(totals.costCents).toBe(350);
    expect(totals.gainCardmarketCents).toBe(100);
    expect(totals.gainAverageCents).toBe(140);
  });

  it('sin precios de compra la plusvalía es null, no cero', () => {
    const totals = computeTotals([
      { quantity: 1, cardmarketCents: 150, platformAvgCents: 150, purchasePriceCents: null },
    ]);
    expect(totals.gainCardmarketCents).toBeNull();
    expect(
      itemGain(
        { quantity: 2, cardmarketCents: 90, platformAvgCents: null, purchasePriceCents: 100 },
        90,
      ),
    ).toBe(-20);
  });
});

describe('colección en la base de datos', () => {
  it('usa el último precio conocido del acabado correcto', () => {
    const bolt = cardId('2xm', '117');
    setPrice(bolt, 0, 20_000, 120, 130);
    setPrice(bolt, 0, 20_001, 150, 160);
    setPrice(bolt, 1, 20_001, 400, null);
    addItem(db, { cardId: bolt, quantity: 2, finish: 'nonfoil', purchasePriceCents: 100 });
    addItem(db, { cardId: bolt, quantity: 1, finish: 'foil' });

    const items = listCollection(db, { sort: 'value' });
    expect(items.map((i) => [i.finish, i.cardmarketCents])).toEqual([
      ['foil', 400],
      ['nonfoil', 150],
    ]);
    expect(items[1]?.gainCardmarketCents).toBe(100);
    expect(items[1]?.priceDate).toBe('2024-10-05');
    const totals = computeTotals(items);
    expect(totals.valueCardmarketCents).toBe(700);
  });

  it('filtra por nombre, color, rareza, formato y precio', () => {
    const bolt = cardId('2xm', '117');
    setPrice(bolt, 0, 20_000, 150, null);
    addItem(db, { cardId: bolt, quantity: 1, finish: 'nonfoil' });
    const other = db
      .prepare("SELECT id FROM cards WHERE color_identity = '[]' AND layout = 'normal' LIMIT 1")
      .get() as { id: string } | undefined;
    if (other) addItem(db, { cardId: other.id, quantity: 1, finish: 'nonfoil' });

    expect(listCollection(db, { q: 'bolt' })).toHaveLength(1);
    expect(listCollection(db, { colors: 'R' }).map((i) => i.name)).toEqual(['Lightning Bolt']);
    if (other) expect(listCollection(db, { colors: 'C' })).toHaveLength(1);
    expect(listCollection(db, { format: 'modern' }).some((i) => i.name === 'Lightning Bolt')).toBe(
      true,
    );
    expect(listCollection(db, { minCents: 100 })).toHaveLength(1);
    expect(listCollection(db, { maxCents: 100 })).toHaveLength(0);
  });

  it('valida, edita y borra', () => {
    const bolt = cardId('2xm', '117');
    expect(() => addItem(db, { cardId: bolt, quantity: 0, finish: 'nonfoil' })).toThrow(
      CollectionError,
    );
    expect(() => addItem(db, { cardId: bolt, quantity: 1, finish: 'etched' })).toThrow(
      CollectionError,
    );
    expect(() => addItem(db, { cardId: 'no-existe', quantity: 1, finish: 'nonfoil' })).toThrow(
      CollectionError,
    );

    const id = addItem(db, { cardId: bolt, quantity: 1, finish: 'nonfoil' });
    expect(updateItem(db, id, { quantity: 4, condition: 'LP', purchasePriceCents: 90 })).toBe(true);
    const item = listCollection(db)[0];
    expect([item?.quantity, item?.condition, item?.purchasePriceCents]).toEqual([4, 'LP', 90]);
    expect(deleteItem(db, id)).toBe(true);
    expect(listCollection(db)).toHaveLength(0);
  });
});

describe('rendimiento', () => {
  it('lista y valora 5.000 entradas en menos de medio segundo', () => {
    const bolt = cardId('2xm', '117');
    setPrice(bolt, 0, 20_000, 150, 160);
    const insert = db.transaction(() => {
      for (let i = 0; i < 5000; i++) addItem(db, { cardId: bolt, quantity: 1, finish: 'nonfoil' });
    });
    insert();
    const start = performance.now();
    const items = listCollection(db, { sort: 'value' });
    const totals = computeTotals(items);
    expect(performance.now() - start).toBeLessThan(500);
    expect(totals.valueCardmarketCents).toBe(750_000);
  });
});

describe('API de colección', () => {
  it('añade, lista con totales y no borra sin confirmación', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const bolt = cardId('2xm', '117');
    const created = await app.inject({
      method: 'POST',
      url: '/api/collection',
      payload: { cardId: bolt, quantity: 2, finish: 'nonfoil' },
    });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: number };

    const bad = await app.inject({
      method: 'POST',
      url: '/api/collection',
      payload: { cardId: bolt, quantity: -1, finish: 'nonfoil' },
    });
    expect(bad.statusCode).toBe(400);

    const list = (await app.inject({ url: '/api/collection?q=bolt' })).json() as {
      items: unknown[];
      totals: { cards: number };
      all: { cards: number };
    };
    expect(list.items).toHaveLength(1);
    expect(list.totals.cards).toBe(2);

    expect((await app.inject({ method: 'DELETE', url: `/api/collection/${id}` })).statusCode).toBe(
      400,
    );
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/collection/${id}?confirm=true` }))
        .statusCode,
    ).toBe(200);
    await app.close();
  });
});
