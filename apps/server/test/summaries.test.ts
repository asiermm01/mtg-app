import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { getBudget } from '../src/ai/budget.js';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { addItem } from '../src/collection/service.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import { createReview } from '../src/reviews/service.js';
import { analyzeSummary } from '../src/summaries/analysis.js';
import {
  computeSummaryData,
  createSummary,
  ensurePeriodicSummaries,
  findUnverifiedNumbers,
  listSummaries,
} from '../src/summaries/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt: string;

function setPrice(id: string, day: number, cm: number) {
  const key = (db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(id) as { key: number })
    .key;
  db.prepare(
    'INSERT OR REPLACE INTO price_history (card_key, finish, day, cardmarket_cents, platform_avg_cents) VALUES (?, 0, ?, ?, NULL)',
  ).run(key, day, cm);
}

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-sum-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
});

describe('cifras del resumen (sin IA)', () => {
  it('reúne variaciones del mercado y de la colección y el valor según las revisiones', () => {
    setPrice(bolt, 100, 300);
    addItem(db, { cardId: bolt, quantity: 2, finish: 'nonfoil' });
    createReview(db);
    setPrice(bolt, 107, 450);
    createReview(db);
    const d = computeSummaryData(db, 'week');
    expect(d.enoughHistory).toBe(true);
    expect(d.market.up.map((m) => [m.name, m.changeBasisPoints])).toEqual([
      ['Lightning Bolt', 5000],
    ]);
    expect(d.collection.up[0]?.inCollection).toBe(2);
    expect(d.collectionValue).toMatchObject({
      reviewsInPeriod: 2,
      fromCents: 600,
      toCents: 900,
      changeCents: 300,
    });
  });

  it('se generan solas la semanal y la mensual, sin repetir', () => {
    expect(ensurePeriodicSummaries(db).map((s) => s.period)).toEqual(['week', 'month']);
    expect(ensurePeriodicSummaries(db)).toHaveLength(0);
    const later = new Date(Date.now() + 8 * 86_400_000);
    expect(ensurePeriodicSummaries(db, later).map((s) => s.period)).toEqual(['week']);
    expect(listSummaries(db)).toHaveLength(3);
  });

  it('detecta cifras del texto que no están en los datos', () => {
    setPrice(bolt, 100, 300);
    setPrice(bolt, 107, 450);
    const d = computeSummaryData(db, 'week');
    expect(
      findUnverifiedNumbers('Lightning Bolt pasó de 3,00 € a 4,50 € (+50,0 %) en 7 días.', d),
    ).toEqual([]);
    expect(findUnverifiedNumbers('Subió un 37 % y vale 9,99 € desde el 2026-12-01.', d)).toEqual([
      '37',
      '9,99',
    ]);
  });
});

describe('análisis con IA (solo bajo demanda)', () => {
  it('guarda el texto, solo acepta cartas de los datos y registra las recomendaciones como predicciones', async () => {
    setPrice(bolt, 100, 300);
    setPrice(bolt, 107, 450);
    const s = createSummary(db, 'week');
    const etali = getCardBySetNumber(db, 'mom', '137')?.id;
    const calls: unknown[] = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      calls.push(JSON.parse(String(init.body)));
      return new Response(
        JSON.stringify({
          stop_reason: 'tool_use',
          usage: { input_tokens: 2000, output_tokens: 300 },
          content: [
            {
              type: 'tool_use',
              id: 'a',
              name: 'submit_analysis',
              input: {
                text: 'Lightning Bolt subió un 50,0 % hasta 4,50 €. Otra cifra inventada: 77.',
                recommendations: [
                  {
                    cardId: bolt,
                    action: 'mantener',
                    reason: 'Subida fuerte',
                    horizonWeeks: 12,
                    risks: ['Reimpresión'],
                    reliability: 'posible',
                  },
                  {
                    cardId: etali,
                    action: 'comprar',
                    reason: 'No está en los datos',
                    horizonWeeks: 6,
                    risks: [],
                    reliability: 'probable',
                  },
                ],
              },
            },
          ],
        }),
      );
    }) as unknown as typeof fetch;
    const r = await analyzeSummary(db, {
      id: s.id,
      apiKey: 'k',
      budget: getBudget(db, true),
      fetchImpl,
    });
    expect(calls).toHaveLength(1);
    expect(r.narrative?.recommendations.map((x) => x.name)).toEqual(['Lightning Bolt']);
    expect(r.narrative?.unverifiedNumbers).toEqual(['77']);
    const pred = db
      .prepare('SELECT origin, direction, horizon_weeks, price_at_creation_cents FROM predictions')
      .all();
    expect(pred).toEqual([
      { origin: 'summary', direction: 'flat', horizon_weeks: 12, price_at_creation_cents: 450 },
    ]);
  });

  it('API: exige confirmación', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const list = (await app.inject({ url: '/api/summaries' })).json() as {
      summaries: Array<{ id: number }>;
    };
    expect(list.summaries).toHaveLength(2);
    const id = list.summaries[0]?.id;
    expect((await app.inject({ url: `/api/summaries/${id}` })).json()).toMatchObject({
      analysisEstimate: { configured: false },
    });
    expect(
      (await app.inject({ method: 'POST', url: `/api/summaries/${id}/analysis`, payload: {} }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/summaries/${id}/analysis`,
          payload: { confirm: true },
        })
      ).statusCode,
    ).toBe(402);
    const created = await app.inject({
      method: 'POST',
      url: '/api/summaries',
      payload: { period: 'half_year' },
    });
    expect(created.statusCode).toBe(201);
    await app.close();
  });
});
