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
import { alertTriggered, createAlert, evaluateAlerts } from '../src/favorites/alerts.js';
import {
  addFavorite,
  FavoriteError,
  listFavorites,
  removeFavorite,
} from '../src/favorites/service.js';
import { createReview } from '../src/reviews/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt: string;

function setPrice(id: string, finish: number, day: number, cm: number | null, avg: number | null) {
  const key = (db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(id) as { key: number })
    .key;
  db.prepare(
    `INSERT OR REPLACE INTO price_history (card_key, finish, day, cardmarket_cents, platform_avg_cents)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(key, finish, day, cm, avg);
}

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-fav-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
});

describe('reglas de alertas', () => {
  it('variación porcentual en ambos sentidos, bajar de y superar un precio', () => {
    expect(alertTriggered('change_pct', 20, 120, 100)).toBe(true);
    expect(alertTriggered('change_pct', 20, 80, 100)).toBe(true);
    expect(alertTriggered('change_pct', 20, 119, 100)).toBe(false);
    expect(alertTriggered('change_pct', 20, 120, null)).toBe(false);
    expect(alertTriggered('below_price', 500, 499, null)).toBe(true);
    expect(alertTriggered('below_price', 500, 501, null)).toBe(false);
    expect(alertTriggered('above_price', 500, 500, null)).toBe(true);
    expect(alertTriggered('above_price', 500, null, null)).toBe(false);
  });
});

describe('favoritos', () => {
  it('una carta puede ser favorita sin estar en la colección y guarda el precio al añadirla', () => {
    setPrice(bolt, 0, 100, 200, 220);
    addFavorite(db, bolt, 'nonfoil', 'para el cubo');
    setPrice(bolt, 0, 101, 250, 260);
    const [f] = listFavorites(db);
    expect([
      f?.inCollection,
      f?.priceAtAddCents,
      f?.cardmarketCents,
      f?.changeCents,
      f?.changeBasisPoints,
      f?.note,
    ]).toEqual([0, 200, 250, 50, 2500, 'para el cubo']);
    expect(() => addFavorite(db, bolt, 'etched')).toThrow(FavoriteError);
  });

  it('entran en las revisiones de precios aunque no estén en la colección', () => {
    setPrice(bolt, 1, 100, 900, null);
    addFavorite(db, bolt, 'foil');
    const r = createReview(db);
    expect(r.itemCount).toBe(1);
    expect(r.totalCardmarketCents).toBe(0);
  });

  it('las alertas saltan, se anotan y se rearman; quitar el favorito quita sus alertas', () => {
    setPrice(bolt, 0, 100, 200, null);
    addFavorite(db, bolt, 'nonfoil');
    createAlert(db, {
      targetType: 'favorite',
      targetRef: `${bolt}|nonfoil`,
      kind: 'change_pct',
      threshold: 25,
    });
    createAlert(db, {
      targetType: 'favorite',
      targetRef: `${bolt}|nonfoil`,
      kind: 'below_price',
      threshold: 150,
    });
    expect(evaluateAlerts(db)).toHaveLength(0);
    setPrice(bolt, 0, 101, 260, null);
    const t = evaluateAlerts(db);
    expect(t.map((a) => [a.kind, a.currentCents, a.referenceCents])).toEqual([
      ['change_pct', 260, 200],
    ]);
    const first = (
      db.prepare('SELECT last_triggered_at FROM alerts WHERE kind = ?').get('change_pct') as {
        last_triggered_at: string;
      }
    ).last_triggered_at;
    expect(first).toBeTruthy();
    setPrice(bolt, 0, 102, 210, null);
    evaluateAlerts(db);
    expect(
      db.prepare('SELECT last_triggered_at FROM alerts WHERE kind = ?').get('change_pct'),
    ).toEqual({
      last_triggered_at: null,
    });
    expect(() =>
      createAlert(db, {
        targetType: 'favorite',
        targetRef: 'x',
        kind: 'below_price',
        threshold: 0,
      }),
    ).toThrow();
    removeFavorite(db, bolt, 'nonfoil');
    expect(db.prepare('SELECT COUNT(*) AS n FROM alerts').get()).toEqual({ n: 0 });
  });
});

describe('API de favoritos', () => {
  it('añade, anota, alerta y borra con confirmación', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    setPrice(bolt, 0, 100, 200, null);
    expect(
      (await app.inject({ method: 'POST', url: '/api/favorites', payload: { cardId: bolt } }))
        .statusCode,
    ).toBe(201);
    expect((await app.inject({ url: `/api/favorites/card/${bolt}` })).json()).toEqual({
      finishes: ['nonfoil'],
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/favorites/${bolt}/nonfoil`,
      payload: { note: 'nota' },
    });
    const alert = await app.inject({
      method: 'POST',
      url: '/api/alerts',
      payload: {
        targetType: 'favorite',
        targetRef: `${bolt}|nonfoil`,
        kind: 'above_price',
        threshold: 150,
      },
    });
    expect(alert.statusCode).toBe(201);
    expect(
      ((await app.inject({ url: '/api/alerts/triggered' })).json() as { alerts: unknown[] }).alerts,
    ).toHaveLength(1);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/favorites/${bolt}/nonfoil` })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/favorites/${bolt}/nonfoil?confirm=true` }))
        .statusCode,
    ).toBe(200);
    await app.close();
  });
});
