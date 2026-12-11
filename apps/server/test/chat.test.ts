import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { getBudget } from '../src/ai/budget.js';
import { getThread, runScenario, scenarioToPredictions, sendChatMessage } from '../src/ai/chat.js';
import { readMessageStream } from '../src/ai/stream.js';
import { executeTool, priceByName } from '../src/ai/tools.js';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { addItem } from '../src/collection/service.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt: string;

/** Convierte una lista de eventos en un cuerpo SSE como el de la API. */
function sseBody(events: Array<Record<string, unknown>>): ReadableStream<Uint8Array> {
  const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(c) {
      // En trozos pequeños para probar el troceado.
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
      c.close();
    },
  });
}

function toolTurn(name: string, input: Record<string, unknown>) {
  return [
    { type: 'message_start', message: { usage: { input_tokens: 1000, output_tokens: 1 } } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: `t-${name}`, name, input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input).slice(0, 5) },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input).slice(5) },
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 50 } },
  ];
}

function textTurn(text: string) {
  return [
    { type: 'message_start', message: { usage: { input_tokens: 1500, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: text.slice(0, 10) },
    },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(10) } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 80 } },
  ];
}

/** API falsa: Claude devuelve los turnos en orden; Scryfall devuelve Lightning Bolt. */
function fakeFetch(turns: Array<Array<Record<string, unknown>>>) {
  const calls: string[] = [];
  let i = 0;
  const impl = (async (url: string) => {
    calls.push(url);
    if (url.startsWith('https://api.scryfall.com')) {
      return new Response(
        JSON.stringify({
          data: [{ name: 'Lightning Bolt' }, { name: 'No Existe' }],
          has_more: false,
          total_cards: 2,
        }),
      );
    }
    return new Response(sseBody(turns[i++] ?? textTurn('fin')));
  }) as unknown as typeof fetch;
  return { impl, calls };
}

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-chat-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
  const key = (
    db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(bolt) as { key: number }
  ).key;
  db.prepare('INSERT INTO price_history VALUES (?, 0, 20000, 150, 170)').run(key);
});

describe('streaming', () => {
  it('reconstruye texto y herramientas aunque lleguen troceados', async () => {
    const chunks: string[] = [];
    const r = await readMessageStream(sseBody([...toolTurn('get_collection', { limit: 3 })]), {});
    expect(r.blocks).toEqual([
      { type: 'tool_use', id: 't-get_collection', name: 'get_collection', input: { limit: 3 } },
    ]);
    const t = await readMessageStream(sseBody(textTurn('Hola, esto es una prueba')), {
      onText: (c) => chunks.push(c),
    });
    expect(chunks.join('')).toBe('Hola, esto es una prueba');
    expect([t.stopReason, t.inputTokens, t.outputTokens]).toEqual(['end_turn', 1500, 81]);
  });
});

describe('herramientas', () => {
  it('colección, precios por nombre, simulaciones y Scryfall', async () => {
    addItem(db, { cardId: bolt, quantity: 2, finish: 'nonfoil', purchasePriceCents: 100 });
    const ctx = { db, queries: [] as string[], fetchImpl: fakeFetch([]).impl };
    expect(await executeTool(ctx, 'get_collection', {})).toMatchObject({
      totalCards: 2,
      valueCardmarketCents: 300,
    });
    expect(priceByName(db, 'lightning bolt')).toMatchObject({ cardId: bolt, cardmarketCents: 150 });
    expect(await executeTool(ctx, 'get_card_prices', { name: 'Lightning Bolt' })).toMatchObject({
      cardmarketCents: 150,
    });
    expect(await executeTool(ctx, 'get_card_prices', { name: 'Nada' })).toMatchObject({
      error: expect.any(String),
    });
    expect(await executeTool(ctx, 'get_simulations', {})).toMatchObject({
      dashboard: { trades: 0 },
    });
    const s = (await executeTool(ctx, 'search_scryfall', { query: 'o:damage' })) as {
      cards: Array<{ name: string; cardId: string | null }>;
    };
    expect(s.cards.map((c) => [c.name, Boolean(c.cardId)])).toEqual([
      ['Lightning Bolt', true],
      ['No Existe', false],
    ]);
    expect(ctx.queries).toEqual(['o:damage']);
  });
});

describe('chat y escenarios', () => {
  it('chat en streaming que guarda la conversación con las herramientas usadas y el coste', async () => {
    const fake = fakeFetch([
      toolTurn('get_collection', {}),
      textTurn('[CONFIRMADO] Tu colección vale 0,00 €.'),
    ]);
    const streamed: string[] = [];
    const tools: string[] = [];
    const r = await sendChatMessage(db, {
      text: '¿Cuánto vale mi colección?',
      apiKey: 'k',
      budget: getBudget(db, true),
      fetchImpl: fake.impl,
      events: { onText: (t) => streamed.push(t), onTool: (n) => tools.push(n) },
    });
    expect(streamed.join('')).toContain('CONFIRMADO');
    expect(tools).toEqual(['get_collection']);
    const msgs = getThread(db, r.threadId);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[1]?.toolsUsed.map((t) => t.name)).toEqual(['get_collection']);
    expect(msgs[1]?.costCents).toBeGreaterThanOrEqual(0);
  });

  it('escenario: solo acepta cartas con una búsqueda real detrás y se convierte en predicciones', async () => {
    const fake = fakeFetch([
      toolTurn('search_scryfall', { query: 'o:"deals 3 damage"' }),
      toolTurn('submit_scenario', {
        interpretation: 'Reimpresión de quemaduras',
        cards: [
          {
            name: 'Lightning Bolt',
            direction: 'down',
            reason: 'Reimpresión',
            reliability: 'probable',
            query: 'o:"deals 3 damage"',
          },
          {
            name: 'Lightning Bolt',
            direction: 'up',
            reason: 'Sin búsqueda',
            reliability: 'posible',
            query: 'inventada',
          },
          {
            name: 'No Existe',
            direction: 'up',
            reason: 'x',
            reliability: 'posible',
            query: 'o:"deals 3 damage"',
          },
        ],
      }),
    ]);
    const s = await runScenario(db, {
      text: 'Reimprimen Lightning Bolt',
      apiKey: 'k',
      budget: getBudget(db, true),
      fetchImpl: fake.impl,
    });
    expect(s.queries).toEqual(['o:"deals 3 damage"']);
    expect(s.cards.map((c) => [c.name, c.direction])).toEqual([['Lightning Bolt', 'down']]);
    expect(s.discarded.map((d) => d.why)).toEqual([
      'cita una búsqueda que no se hizo',
      'no está en el catálogo',
    ]);
    expect(scenarioToPredictions(db, s.id)).toBe(1);
    expect(scenarioToPredictions(db, s.id)).toBe(0);
  });

  it('API: exige confirmación y bloquea sin clave', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    expect(
      (await app.inject({ method: 'POST', url: '/api/chat/messages', payload: { text: 'hola' } }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/chat/messages',
          payload: { text: 'hola', confirm: true },
        })
      ).statusCode,
    ).toBe(402);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/scenarios',
          payload: { text: 'x', confirm: true },
        })
      ).statusCode,
    ).toBe(402);
    expect((await app.inject({ url: '/api/chat/estimate' })).json()).toMatchObject({
      configured: false,
    });
    await app.close();
  });
});
