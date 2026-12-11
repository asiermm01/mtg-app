import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { costMicroUsd, getBudget, microUsdToEurCents, recordUsage } from '../src/ai/budget.js';
import { estimateExplanationCents, explainMove, makeToolExecutor } from '../src/ai/explain.js';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt: string;

/** API de Claude falsa: primero pide herramientas, después entrega la explicación. */
function fakeClaude(final: Record<string, unknown>) {
  const calls: Array<Record<string, unknown>> = [];
  const impl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push(body);
    const content =
      calls.length === 1
        ? [
            { type: 'text', text: 'Consulto los datos.' },
            { type: 'tool_use', id: 't1', name: 'get_price_history', input: { days: 30 } },
            { type: 'tool_use', id: 't2', name: 'get_card_info', input: {} },
          ]
        : [{ type: 'tool_use', id: 't3', name: 'submit_explanation', input: final }];
    return new Response(
      JSON.stringify({
        content,
        stop_reason: 'tool_use',
        usage: { input_tokens: 3000, output_tokens: 400 },
      }),
    );
  }) as unknown as typeof fetch;
  return { impl, calls };
}

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-ai-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
  db.prepare(
    "INSERT INTO fx_rates (date, base, quote, rate) VALUES ('2026-12-01', 'EUR', 'USD', 1.25)",
  ).run();
});

describe('control de gasto (D3)', () => {
  it('calcula el coste con los precios de Haiku 5.5 y su tramo largo', () => {
    expect(costMicroUsd('claude-haiku-5-5', 100_000, 0)).toBe(10_000);
    expect(costMicroUsd('claude-haiku-5-5', 0, 1_000_000)).toBe(500_000);
    expect(costMicroUsd('claude-haiku-5-5', 200_000, 0)).toBe(100_000);
    expect(microUsdToEurCents(125_000, 1.25)).toBe(10);
  });

  it('suma el gasto del mes y bloquea al llegar al límite', async () => {
    expect(getBudget(db, true).remainingCents).toBe(200);
    // 2,50 USD = 2 € con 1,25 USD/€
    db.prepare(
      "INSERT INTO ai_usage (created_at, feature, model, input_tokens, output_tokens, cost_micro_usd) VALUES (?, 'x', 'm', 0, 0, 2500000)",
    ).run(new Date().toISOString());
    const b = getBudget(db, true);
    expect([b.spentCents, b.remainingCents]).toEqual([200, 0]);
    const fake = fakeClaude({ noClearExplanation: true, hypotheses: [] });
    await expect(
      explainMove(db, {
        apiKey: 'k',
        budget: b,
        cardId: bolt,
        finish: 'nonfoil',
        windowDays: 7,
        changeBasisPoints: 100,
        fetchImpl: fake.impl,
      }),
    ).rejects.toThrow(/Límite mensual/);
    expect(fake.calls).toHaveLength(0);
  });

  it('sin clave de API no llama', async () => {
    const fake = fakeClaude({ noClearExplanation: true, hypotheses: [] });
    await expect(
      explainMove(db, {
        apiKey: undefined,
        budget: getBudget(db, false),
        cardId: bolt,
        finish: 'nonfoil',
        windowDays: 7,
        changeBasisPoints: 100,
        fetchImpl: fake.impl,
      }),
    ).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });

  it('la estimación es de céntimos con el modelo ligero', () => {
    expect(estimateExplanationCents(db, 'claude-haiku-5-5')).toBeLessThanOrEqual(1);
  });
});

describe('posible explicación', () => {
  it('usa herramientas locales, guarda hipótesis con fiabilidad y registra el coste', async () => {
    const fake = fakeClaude({
      noClearExplanation: false,
      hypotheses: [
        {
          claim: 'Reimpresión anunciada',
          evidence: ['Nueva edición con fecha futura'],
          reliability: 'confirmado',
        },
        { claim: 'Sin pruebas', evidence: [], reliability: 'probable' },
        { claim: 'Rara', evidence: ['x'], reliability: 'seguro' },
      ],
    });
    const e = await explainMove(db, {
      apiKey: 'k',
      budget: getBudget(db, true),
      cardId: bolt,
      finish: 'nonfoil',
      windowDays: 30,
      changeBasisPoints: -1500,
      fetchImpl: fake.impl,
    });
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]?.model).toBe('claude-haiku-5-5');
    expect(e.toolsUsed).toEqual(['get_price_history', 'get_card_info']);
    // Sin evidencia o con fiabilidad desconocida baja a «posible».
    expect(e.hypotheses.map((h) => h.reliability)).toEqual(['confirmado', 'posible', 'posible']);
    expect(e.noClearExplanation).toBe(false);
    expect(e.costCents).toBe(microUsdToEurCents(costMicroUsd('claude-haiku-5-5', 6000, 800), 1.25));
    expect(getBudget(db, true).spentCents).toBeGreaterThan(0);
  });

  it('las herramientas devuelven datos reales de la base de datos', () => {
    const run = makeToolExecutor(db, bolt, 'nonfoil', 7);
    const info = run('get_card_info', {}) as { name: string; legalities: Record<string, string> };
    expect(info.name).toBe('Lightning Bolt');
    expect(info.legalities.modern).toBe('legal');
    expect(run('get_price_history', { days: 7 })).toEqual([]);
    expect(run('get_usage_trend', {})).toMatchObject({ note: expect.any(String) });
    expect(run('nada', {})).toMatchObject({ error: expect.any(String) });
  });

  it('API: exige confirmación y responde 402 al superar el límite', async () => {
    recordUsage(db, 'x', 'claude-haiku-5-5', 50_000_000, 0); // 5 USD
    const fake = fakeClaude({ noClearExplanation: true, hypotheses: [] });
    const app = await buildApp({
      db,
      config: { ...loadConfig({}), anthropicApiKey: 'k' },
      fetchImpl: fake.impl,
    });
    const est = (await app.inject({ url: '/api/explanations/estimate' })).json() as {
      estimatedCents: number;
    };
    expect(est.estimatedCents).toBeGreaterThanOrEqual(0);
    const noConfirm = await app.inject({
      method: 'POST',
      url: '/api/explanations',
      payload: { cardId: bolt },
    });
    expect(noConfirm.statusCode).toBe(400);
    const over = await app.inject({
      method: 'POST',
      url: '/api/explanations',
      payload: { cardId: bolt, confirm: true },
    });
    expect(over.statusCode).toBe(402);
    expect(fake.calls).toHaveLength(0);
    await app.close();
  });
});
