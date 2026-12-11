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
  cardReviewHistory,
  compareReviews,
  createReview,
  diffItems,
  exportReviewsCsv,
  listReviews,
  type ReviewItem,
  totalsOf,
} from '../src/reviews/service.js';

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

const item = (over: Partial<ReviewItem>): ReviewItem => ({
  cardId: 'a',
  finish: 'nonfoil',
  qty: 1,
  isFavorite: false,
  isProxy: false,
  cardmarketCents: null,
  platformAvgCents: null,
  ...over,
});

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-rev-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
});

describe('cálculo de variaciones', () => {
  it('compara el mismo tipo de precio y resalta cambios de 1 € o más por unidad (D7)', () => {
    const changes = diffItems(
      [
        item({ cardId: 'a', cardmarketCents: 500 }),
        item({ cardId: 'b', cardmarketCents: 300, platformAvgCents: 320 }),
        item({ cardId: 'c', cardmarketCents: null, platformAvgCents: 200 }),
      ],
      [
        item({ cardId: 'a', qty: 3, cardmarketCents: 650 }),
        item({ cardId: 'b', cardmarketCents: 350 }),
        item({ cardId: 'c', cardmarketCents: 260, platformAvgCents: 240 }),
        item({ cardId: 'd', cardmarketCents: 100 }),
      ],
      100,
    );
    const [a, b, c, d] = changes;
    expect([a?.unitChangeCents, a?.totalChangeCents, a?.changeBasisPoints, a?.highlighted]).toEqual(
      [150, 450, 3000, true],
    );
    expect([b?.unitChangeCents, b?.highlighted]).toEqual([50, false]);
    // c no tenía Cardmarket antes: se compara la media de plataformas con la media.
    expect([c?.before, c?.after, c?.unitChangeCents]).toEqual([200, 240, 40]);
    // d es nueva: sin variación.
    expect([d?.before, d?.after, d?.unitChangeCents]).toEqual([null, 100, null]);
  });

  it('los totales solo cuentan la colección y separan las cartas sin precio (D5)', () => {
    const t = totalsOf([
      item({ qty: 2, cardmarketCents: 100, platformAvgCents: 120 }),
      item({ qty: 0, isFavorite: true, cardmarketCents: 9999 }),
      item({ qty: 3 }),
    ]);
    expect(t).toEqual({ cardmarket: 200, average: 240, unpriced: 3 });
  });
});

describe('revisiones en la base de datos', () => {
  it('guarda colección, favoritos y proxies y compara con la anterior', () => {
    setPrice(bolt, 0, 20_000, 150, 160);
    addItem(db, { cardId: bolt, quantity: 2, finish: 'nonfoil' });
    db.prepare(
      "INSERT INTO favorites (card_id, finish, added_at) VALUES (?, 'foil', '2026-01-01')",
    ).run(bolt);
    const etali = getCardBySetNumber(db, 'mom', '137');
    db.prepare("INSERT INTO proxy_wishlist (oracle_id, added_at) VALUES (?, '2026-01-01')").run(
      etali?.oracleId,
    );

    const first = createReview(db);
    expect(first.itemCount).toBe(3);
    expect(first.totalCardmarketCents).toBe(300);
    expect(first.dataDate).toBe('2024-10-04');

    setPrice(bolt, 0, 20_001, 300, 310);
    const second = createReview(db, 'tras subida');
    const cmp = compareReviews(db, second.id);
    expect(cmp?.against?.id).toBe(first.id);
    expect(cmp?.totalChangeCardmarketCents).toBe(300);
    const boltChange = cmp?.items.find((i) => i.cardId === bolt && i.finish === 'nonfoil');
    expect([
      boltChange?.unitChangeCents,
      boltChange?.totalChangeCents,
      boltChange?.highlighted,
    ]).toEqual([150, 300, true]);
    expect(cmp?.items.some((i) => i.isProxy)).toBe(true);
    expect(cardReviewHistory(db, bolt, 'nonfoil').map((h) => h.cardmarketCents)).toEqual([
      150, 300,
    ]);
    expect(listReviews(db)).toHaveLength(2);
  });

  it('las revisiones no se pueden modificar ni borrar', () => {
    addItem(db, { cardId: bolt, quantity: 1, finish: 'nonfoil' });
    const r = createReview(db);
    expect(() =>
      db.prepare('UPDATE price_checks SET note = ? WHERE id = ?').run('x', r.id),
    ).toThrow(/no se modifican/);
    expect(() => db.prepare('DELETE FROM price_check_items WHERE check_id = ?').run(r.id)).toThrow(
      /no se borran/,
    );
  });

  it('revisa 5.000 entradas en menos de 30 segundos', () => {
    setPrice(bolt, 0, 20_000, 150, 160);
    db.transaction(() => {
      for (let i = 0; i < 5000; i++) addItem(db, { cardId: bolt, quantity: 1, finish: 'nonfoil' });
    })();
    const start = performance.now();
    const r = createReview(db);
    expect(performance.now() - start).toBeLessThan(30_000);
    expect(r.totalCardmarketCents).toBe(750_000);
  });

  it('exporta el historial a CSV', () => {
    setPrice(bolt, 0, 20_000, 150, null);
    addItem(db, { cardId: bolt, quantity: 1, finish: 'nonfoil' });
    createReview(db);
    const csv = exportReviewsCsv(db);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toContain('cardmarket_eur');
    expect(lines[1]).toContain('Lightning Bolt,2XM,117,nonfoil,1,no,no,1.50,');
  });
});

describe('API de revisiones', () => {
  it('crea, lista, compara y exporta', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    addItem(db, { cardId: bolt, quantity: 1, finish: 'nonfoil' });
    const created = await app.inject({ method: 'POST', url: '/api/reviews', payload: {} });
    expect(created.statusCode).toBe(201);
    const { review } = created.json() as { review: { id: number } };
    expect(
      ((await app.inject({ url: '/api/reviews' })).json() as { reviews: unknown[] }).reviews,
    ).toHaveLength(1);
    expect((await app.inject({ url: `/api/reviews/${review.id}` })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/reviews/999' })).statusCode).toBe(404);
    const csv = await app.inject({ url: '/api/reviews/export.csv' });
    expect(csv.headers['content-type']).toContain('text/csv');
    await app.close();
  });
});
