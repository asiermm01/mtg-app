import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { addItem, listCollection } from '../src/collection/service.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import { evaluateAlerts } from '../src/favorites/alerts.js';
import {
  addProxy,
  importDeckList,
  listProxies,
  markPurchased,
  ProxyError,
  parseDeckLine,
  previewDeckList,
  proxyTotals,
  updateProxy,
} from '../src/proxies/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt: { id: string; oracleId: string };
let etali: { id: string; oracleId: string };

function setPrice(id: string, day: number, cm: number | null, avg: number | null) {
  const key = (db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(id) as { key: number })
    .key;
  db.prepare(
    `INSERT OR REPLACE INTO price_history (card_key, finish, day, cardmarket_cents, platform_avg_cents)
     VALUES (?, 0, ?, ?, ?)`,
  ).run(key, day, cm, avg);
}

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-prx-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  const b = getCardBySetNumber(db, '2xm', '117');
  const e = getCardBySetNumber(db, 'mom', '137');
  bolt = { id: b?.id ?? '', oracleId: b?.oracleId ?? '' };
  etali = { id: e?.id ?? '', oracleId: e?.oracleId ?? '' };
});

describe('listas de mazo', () => {
  it('interpreta los formatos habituales', () => {
    expect(parseDeckLine('1 Lightning Bolt')).toEqual({ quantity: 1, name: 'Lightning Bolt' });
    expect(parseDeckLine('4x Lightning Bolt (2XM) 117')).toEqual({
      quantity: 4,
      name: 'Lightning Bolt',
    });
    expect(parseDeckLine('1 Sol Ring *F* #ramp')).toEqual({ quantity: 1, name: 'Sol Ring' });
    expect(parseDeckLine('Lightning Bolt')).toEqual({ quantity: 1, name: 'Lightning Bolt' });
    expect(parseDeckLine('SB: 2 Lightning Bolt')).toEqual({ quantity: 2, name: 'Lightning Bolt' });
    expect(parseDeckLine('Sideboard')).toBeNull();
    expect(parseDeckLine('// comentario')).toBeNull();
    expect(parseDeckLine('')).toBeNull();
  });

  it('encuentra cartas (también de dos caras por la primera), marca las que tengo y añade el resto', () => {
    addItem(db, { cardId: bolt.id, quantity: 1, finish: 'nonfoil' });
    const text =
      'Commander:\n1 Etali, Primal Conqueror\n\nDeck\n1 Lightning Bolt\n1 Carta Que No Existe\n';
    const lines = previewDeckList(db, text);
    expect(lines.map((l) => [l.name, Boolean(l.oracleId), l.ownedQty])).toEqual([
      ['Etali, Primal Conqueror', true, 0],
      ['Lightning Bolt', true, 1],
      ['Carta Que No Existe', false, 0],
    ]);
    expect(importDeckList(db, text, { deckName: 'Etali' })).toEqual({
      added: 1,
      skippedOwned: 1,
      skippedListed: 0,
      notFound: 1,
    });
    expect(importDeckList(db, text, { deckName: 'Etali' }).skippedListed).toBe(1);
    expect(listProxies(db)[0]?.deckName).toBe('Etali');
  });
});

describe('proxies', () => {
  it('calcula distancia al objetivo, ahorro y totales; alerta al bajar del objetivo', () => {
    setPrice(etali.id, 100, 1000, 1100);
    setPrice(bolt.id, 100, 200, null);
    const a = addProxy(db, {
      oracleId: etali.oracleId,
      priority: 1,
      targetPriceCents: 800,
      preferredCardId: etali.id,
    });
    addProxy(db, { oracleId: bolt.oracleId, priority: 3, targetPriceCents: 250 });
    let items = listProxies(db, { sort: 'saving' });
    expect(
      items.map((i) => [i.name.split(',')[0], i.distanceCents, i.savingCents, i.belowTarget]),
    ).toEqual([
      ['Lightning Bolt', -50, 50, true],
      ['Etali', 200, -200, false],
    ]);
    expect(proxyTotals(items)).toEqual({
      count: 2,
      totalCurrentCents: 1200,
      totalTargetCents: 1050,
      unpriced: 0,
      belowTarget: 1,
    });
    expect(evaluateAlerts(db).map((t) => t.name)).toEqual(['Lightning Bolt']);
    setPrice(etali.id, 101, 790, null);
    expect(
      evaluateAlerts(db)
        .map((t) => t.name)
        .sort(),
    ).toHaveLength(2);
    updateProxy(db, a, { targetPriceCents: null });
    expect(evaluateAlerts(db)).toHaveLength(1);
    items = listProxies(db, { sort: 'priority' });
    expect(items[0]?.priority).toBe(1);
    expect(() => addProxy(db, { oracleId: bolt.oracleId, priority: 5 as 1 })).toThrow(ProxyError);
    expect(() => addProxy(db, { oracleId: bolt.oracleId, preferredCardId: etali.id })).toThrow(
      ProxyError,
    );
  });

  it('«Comprada» la pasa a la colección con su precio de compra y la quita de la lista', () => {
    const id = addProxy(db, { oracleId: bolt.oracleId, targetPriceCents: 300 });
    markPurchased(db, id, { cardId: bolt.id, purchasePriceCents: 180 });
    const col = listCollection(db);
    expect(col.map((i) => [i.name, i.purchasePriceCents])).toEqual([['Lightning Bolt', 180]]);
    expect(listProxies(db)).toHaveLength(0);
    expect(listProxies(db, { includePurchased: true })[0]?.purchasedAt).toBeTruthy();
    expect(() => markPurchased(db, id, {})).toThrow(/ya está marcada/);
    expect(evaluateAlerts(db)).toHaveLength(0);
  });
});

describe('API de proxies', () => {
  it('lista con totales, importa y borra con confirmación', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const imp = await app.inject({
      method: 'POST',
      url: '/api/proxies/import',
      payload: { text: '1 Lightning Bolt', deckName: 'Burn' },
    });
    expect(imp.json()).toMatchObject({ added: 1 });
    const list = (await app.inject({ url: '/api/proxies' })).json() as {
      items: Array<{ id: number }>;
      totals: { count: number };
    };
    expect(list.totals.count).toBe(1);
    const id = list.items[0]?.id;
    expect((await app.inject({ method: 'DELETE', url: `/api/proxies/${id}` })).statusCode).toBe(
      400,
    );
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/proxies/${id}?confirm=true` })).statusCode,
    ).toBe(200);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/proxies',
      payload: { oracleId: 'nada' },
    });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
});
