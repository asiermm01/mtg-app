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
import { computeChange, findMovers } from '../src/movers/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;

function setPrice(id: string, finish: number, day: number, cm: number | null, avg: number | null) {
  const key = (db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(id) as { key: number })
    .key;
  db.prepare(
    `INSERT OR REPLACE INTO price_history (card_key, finish, day, cardmarket_cents, platform_avg_cents)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(key, finish, day, cm, avg);
}

function id(set: string, num: string): string {
  return getCardBySetNumber(db, set, num)?.id ?? '';
}

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-mov-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
});

describe('cálculo de variaciones', () => {
  it('usa Cardmarket si ambos días lo tienen y si no la media', () => {
    expect(
      computeChange(
        { cardmarketCents: 200, platformAvgCents: 999 },
        { cardmarketCents: 300, platformAvgCents: 1 },
      ),
    ).toEqual({
      basis: 'cardmarket',
      fromCents: 200,
      toCents: 300,
      changeCents: 100,
      changeBasisPoints: 5000,
    });
    expect(
      computeChange(
        { cardmarketCents: null, platformAvgCents: 400 },
        { cardmarketCents: 500, platformAvgCents: 300 },
      ),
    ).toMatchObject({ basis: 'average', changeCents: -100, changeBasisPoints: -2500 });
    expect(
      computeChange(
        { cardmarketCents: null, platformAvgCents: null },
        { cardmarketCents: 5, platformAvgCents: 5 },
      ),
    ).toBeNull();
    expect(
      computeChange(
        { cardmarketCents: 0, platformAvgCents: null },
        { cardmarketCents: 5, platformAvgCents: null },
      ),
    ).toBeNull();
  });
});

describe('mayores variaciones', () => {
  it('ordena subidas y bajadas, respeta el precio mínimo y el ámbito', () => {
    const bolt = id('2xm', '117');
    const etali = id('mom', '137');
    // día 100 → día 107 (7 días)
    setPrice(bolt, 0, 100, 200, null);
    setPrice(bolt, 0, 107, 300, null);
    setPrice(etali, 0, 100, 1000, null);
    setPrice(etali, 0, 107, 800, null);
    setPrice(bolt, 1, 100, 100, null);
    setPrice(bolt, 1, 107, 150, null);

    const all = findMovers(db, { windowDays: 7, scope: 'market', minCents: 0, limit: 10 });
    expect(all.enoughHistory).toBe(true);
    expect(all.up.map((m) => [m.name, m.finish, m.changeBasisPoints])).toEqual([
      ['Lightning Bolt', 'nonfoil', 5000],
      ['Lightning Bolt', 'foil', 5000],
    ]);
    expect(all.down[0]).toMatchObject({ changeCents: -200, changeBasisPoints: -2000 });

    expect(
      findMovers(db, { windowDays: 7, scope: 'market', minCents: 200, limit: 10 }).up,
    ).toHaveLength(1);

    addItem(db, { cardId: etali, quantity: 2, finish: 'nonfoil' });
    const mine = findMovers(db, { windowDays: 7, scope: 'collection', minCents: 0, limit: 10 });
    expect(mine.up).toHaveLength(0);
    expect(mine.down.map((m) => [m.inCollection, m.fromDate])).toEqual([[2, '1970-04-11']]);
  });

  it('avisa si no hay historial suficiente para la ventana', () => {
    setPrice(id('2xm', '117'), 0, 100, 200, null);
    setPrice(id('2xm', '117'), 0, 120, 300, null);
    const r = findMovers(db, { windowDays: 30, scope: 'market', minCents: 0, limit: 10 });
    expect(r.enoughHistory).toBe(false);
    expect(
      findMovers(db, { windowDays: 7, scope: 'market', minCents: 0, limit: 10 }).up,
    ).toHaveLength(1);
  });

  it('API con valores por defecto', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const res = await app.inject({ url: '/api/movers?window=999' });
    expect(res.json()).toMatchObject({ windowDays: 7, enoughHistory: false });
    await app.close();
  });
});
