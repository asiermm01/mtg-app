import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { addItem } from '../src/collection/service.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import { createMcpServer, INSTRUCTIONS } from '../src/mcp/server.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
  };
  const text = r.content[0]?.text ?? '';
  return { isError: Boolean(r.isError), text, data: r.isError ? null : JSON.parse(text) };
}

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-mcp-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
  const key = (
    db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(bolt) as { key: number }
  ).key;
  db.prepare('INSERT INTO price_history VALUES (?, 0, 20000, 150, 170)').run(key);
  db.prepare('INSERT INTO price_history VALUES (?, 0, 20007, 300, 320)').run(key);
  const server = createMcpServer(db, {
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({ data: [{ name: 'Lightning Bolt' }], has_more: false, total_cards: 1 }),
      )) as unknown as typeof fetch,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
});

describe('conector MCP', () => {
  it('anuncia instrucciones y herramientas; las de lectura van marcadas', async () => {
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'create_simulation',
        'get_card',
        'get_collection',
        'get_movers',
        'get_platform_fees',
        'get_simulations',
        'get_summaries',
        'get_trends',
        'net_for_sale',
        'save_explanation',
        'save_prediction',
        'save_scenario',
        'save_summary_analysis',
        'search_cards',
        'search_scryfall',
      ].sort(),
    );
    expect(tools.find((t) => t.name === 'get_card')?.annotations?.readOnlyHint).toBe(true);
    expect(
      tools.find((t) => t.name === 'save_scenario')?.annotations?.readOnlyHint,
    ).toBeUndefined();
  });

  it('lee colección, carta, variaciones y tarifas en euros', async () => {
    addItem(db, { cardId: bolt, quantity: 2, finish: 'nonfoil', purchasePriceCents: 100 });
    const col = await call('get_collection');
    expect(col.data.totals).toMatchObject({ cards: 2, valueCardmarketEur: 6 });
    expect(col.data.items[0]).toMatchObject({ name: 'Lightning Bolt', cardmarket: 3 });

    const card = await call('get_card', { name: 'Lightning Bolt' });
    expect(card.data).toMatchObject({ cardId: bolt, name: 'Lightning Bolt' });
    expect(card.data.pricesEur[0]).toMatchObject({ finish: 'nonfoil', cardmarket: 3 });

    const unknown = await call('get_card', { name: 'Lightnin Bolt' });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('Lightning Bolt');

    const fees = await call('get_platform_fees');
    expect(fees.data.some((p: { id: string }) => p.id === 'cardmarket')).toBe(true);
    const net = await call('net_for_sale', { platformId: 'cardmarket', unitPricesEur: [3] });
    expect(net.data.grossEur).toBe(3);
    expect(net.data.netEur).toBeLessThan(3);

    const mv = await call('get_movers', { windowDays: 7, scope: 'market', minEur: 1 });
    expect(mv.isError).toBe(false);
    expect((await call('search_scryfall', { query: 'o:damage' })).isError).toBe(false);
  });

  it('guarda explicación sin coste de IA y baja a «posible» las hipótesis sin evidencia', async () => {
    const r = await call('save_explanation', {
      cardId: bolt,
      windowDays: 7,
      changePct: 100,
      noClearExplanation: false,
      hypotheses: [
        { claim: 'Reimpresión cancelada', evidence: [], reliability: 'confirmado' },
        { claim: 'Sube en Commander', evidence: ['rango EDHREC'], reliability: 'probable' },
      ],
      sources: ['https://example.org'],
    });
    expect(r.data).toMatchObject({ saved: true, hypotheses: 2 });
    const row = db.prepare('SELECT * FROM explanations').get() as Record<string, string | null>;
    expect(row.ai_usage_id).toBeNull();
    const h = JSON.parse(String(row.hypotheses));
    expect(h.hypotheses.map((x: { reliability: string }) => x.reliability)).toEqual([
      'posible',
      'probable',
    ]);
    expect((db.prepare('SELECT COUNT(*) n FROM ai_usage').get() as { n: number }).n).toBe(0);
  });

  it('el escenario descarta cartas sin evidencia o fuera del catálogo', async () => {
    const r = await call('save_scenario', {
      scenario: 'Reimpresión de Bolt',
      interpretation: 'Bajaría',
      searches: ['!"Lightning Bolt"'],
      cards: [
        {
          name: 'Lightning Bolt',
          direction: 'down',
          reason: 'reimpresión',
          reliability: 'posible',
          evidence: 'set:xyz',
        },
        {
          name: 'Lightning Bolt',
          direction: 'down',
          reason: 'x',
          reliability: 'posible',
          evidence: ' ',
        },
        {
          name: 'Carta Inventada',
          direction: 'up',
          reason: 'x',
          reliability: 'posible',
          evidence: 'algo',
        },
      ],
    });
    expect(r.data.cards).toBe(1);
    expect(r.data.discarded.map((d: { why: string }) => d.why)).toEqual([
      'sin evidencia',
      'no está en el catálogo',
    ]);
  });

  it('crea simulaciones y predicciones validadas', async () => {
    const s = await call('create_simulation', {
      name: 'Lightning Bolt',
      side: 'buy',
      priceEur: 3,
      reason: 'prueba',
    });
    expect(s.data).toMatchObject({ saved: true, card: 'Lightning Bolt' });
    expect(
      (
        await call('create_simulation', {
          side: 'buy',
          priceEur: -1,
          reason: 'x',
          name: 'Lightning Bolt',
        })
      ).isError,
    ).toBe(true);

    const p = await call('save_prediction', {
      cardId: bolt,
      horizonWeeks: 6,
      direction: 'up',
      reliability: 'posible',
      reason: 'uso al alza',
    });
    expect(p.data).toMatchObject({ saved: true, startPriceEur: 3 });
    const row = db.prepare('SELECT origin, threshold_pct_bp FROM predictions').get();
    expect(row).toEqual({ origin: 'chat', threshold_pct_bp: 1000 });
  });
});
