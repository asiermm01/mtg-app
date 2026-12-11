import type { Db } from '../db/connection.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';
import {
  assertWithinBudget,
  type Budget,
  costMicroUsd,
  microUsdToEurCents,
  recordUsage,
  usdPerEur,
} from './budget.js';
import { runStreamingToolLoop, type StreamEvents } from './stream.js';
import { executeTool, priceByName, TOOL_DEFS, type ToolContext } from './tools.js';

// Chat de nichos y escenarios (F4, APP-17). Solo por orden directa, con coste previo y límite (D3).

const CHAT_ESTIMATE = { inputTokens: 25_000, outputTokens: 1_500 };
const SCENARIO_ESTIMATE = { inputTokens: 30_000, outputTokens: 2_500 };

export function estimateCents(db: Db, model: string, kind: 'chat' | 'scenario'): number {
  const e = kind === 'chat' ? CHAT_ESTIMATE : SCENARIO_ESTIMATE;
  return microUsdToEurCents(costMicroUsd(model, e.inputTokens, e.outputTokens), usdPerEur(db));
}

const CHAT_SYSTEM = `Eres un analista honesto del mercado de cartas de Magic: The Gathering. Hablas con un comprador y vendedor particular de España.
Reglas:
- Separa datos de opinión. Marca cada afirmación con su fiabilidad: [CONFIRMADO] si sale de los datos de las herramientas, [PROBABLE] o [POSIBLE] si es tu interpretación.
- Usa las herramientas para obtener datos; no inventes precios, cifras ni fechas. Precios en euros (los céntimos de las herramientas divídelos entre 100).
- Si los datos no dan la razón al usuario, díselo con claridad y explica por qué.
- No das asesoramiento financiero personalizado: das análisis y riesgos (reimpresiones, prohibiciones, liquidez, comisiones).
- Español, conciso.`;

export function listThreads(
  db: Db,
): Array<{ id: number; title: string | null; createdAt: string; messages: number }> {
  return (
    db
      .prepare(
        'SELECT t.id, t.title, t.created_at, COUNT(m.id) AS n FROM chat_threads t LEFT JOIN chat_messages m ON m.thread_id = t.id GROUP BY t.id ORDER BY t.id DESC',
      )
      .all() as Array<{ id: number; title: string | null; created_at: string; n: number }>
  ).map((r) => ({ id: r.id, title: r.title, createdAt: r.created_at, messages: r.n }));
}

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  toolsUsed: Array<{ name: string; input: Record<string, unknown> }>;
  createdAt: string;
  costCents: number | null;
}

export function getThread(db: Db, id: number): ChatMessage[] {
  const rate = usdPerEur(db);
  return (
    db
      .prepare(
        `SELECT m.id, m.role, m.content, m.tools_used, m.created_at, u.cost_micro_usd FROM chat_messages m
         LEFT JOIN ai_usage u ON u.id = m.ai_usage_id WHERE m.thread_id = ? ORDER BY m.id`,
      )
      .all(id) as Array<{
      id: number;
      role: 'user' | 'assistant';
      content: string;
      tools_used: string | null;
      created_at: string;
      cost_micro_usd: number | null;
    }>
  ).map((r) => ({
    id: r.id,
    role: r.role,
    content: r.content,
    toolsUsed: r.tools_used ? (JSON.parse(r.tools_used) as ChatMessage['toolsUsed']) : [],
    createdAt: r.created_at,
    costCents: r.cost_micro_usd === null ? null : microUsdToEurCents(r.cost_micro_usd, rate),
  }));
}

export function deleteThread(db: Db, id: number): boolean {
  return db.transaction(() => {
    db.prepare('DELETE FROM chat_messages WHERE thread_id = ?').run(id);
    return db.prepare('DELETE FROM chat_threads WHERE id = ?').run(id).changes > 0;
  })();
}

/** Envía un mensaje al chat (creando la conversación si hace falta) y emite la respuesta en streaming. */
export async function sendChatMessage(
  db: Db,
  opts: {
    threadId?: number;
    text: string;
    apiKey: string | undefined;
    budget: Budget;
    events?: StreamEvents;
    fetchImpl?: typeof fetch;
  },
): Promise<{ threadId: number; message: ChatMessage }> {
  const text = opts.text.trim();
  if (!text) throw new Error('Escribe un mensaje.');
  assertWithinBudget(opts.budget, estimateCents(db, opts.budget.model, 'chat'));
  const now = () => new Date().toISOString();
  const threadId =
    opts.threadId ??
    Number(
      db
        .prepare('INSERT INTO chat_threads (title, created_at) VALUES (?, ?)')
        .run(text.slice(0, 80), now()).lastInsertRowid,
    );
  const history = getThread(db, threadId)
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content }));
  db.prepare(
    "INSERT INTO chat_messages (thread_id, role, content, created_at) VALUES (?, 'user', ?, ?)",
  ).run(threadId, text, now());
  const ctx: ToolContext = { db, fetchImpl: opts.fetchImpl, queries: [] };
  const result = await runStreamingToolLoop({
    apiKey: opts.apiKey as string,
    model: opts.budget.model,
    system: CHAT_SYSTEM,
    messages: [...history, { role: 'user', content: text }],
    tools: Object.values(TOOL_DEFS),
    execute: (name, input) => executeTool(ctx, name, input),
    events: opts.events,
    maxRounds: 5,
    fetchImpl: opts.fetchImpl,
  });
  const usage = recordUsage(db, 'chat', opts.budget.model, result.inputTokens, result.outputTokens);
  const id = Number(
    db
      .prepare(
        "INSERT INTO chat_messages (thread_id, role, content, tools_used, created_at, ai_usage_id) VALUES (?, 'assistant', ?, ?, ?, ?)",
      )
      .run(
        threadId,
        result.text || '(sin respuesta)',
        JSON.stringify(result.toolsUsed),
        now(),
        usage.id,
      ).lastInsertRowid,
  );
  return { threadId, message: getThread(db, threadId).find((m) => m.id === id) as ChatMessage };
}

// ---------------------------------------------------------------------------
// Escenarios
// ---------------------------------------------------------------------------

const SCENARIO_SYSTEM = `Eres un analista del mercado de Magic: The Gathering. El usuario describe un escenario (un spoiler, una prohibición, una reimpresión anunciada).
Pasos:
1. Tradúcelo a una o varias búsquedas con la sintaxis de Scryfall y ejecútalas con search_scryfall (como mucho 4).
2. Con get_card_prices, mira el precio y el uso de las cartas más relevantes.
3. Entrega con submit_scenario una lista ordenada de cartas afectadas (máximo 15). Cada carta debe salir de una búsqueda que hayas hecho (indica cuál en "query"), con dirección esperada del precio (up o down), motivo breve y fiabilidad (confirmado, probable o posible). Ninguna carta sin evidencia.
No inventes cifras. Español.`;

const SCENARIO_TOOL = {
  name: 'submit_scenario',
  description: 'Entrega el análisis del escenario.',
  input_schema: {
    type: 'object',
    properties: {
      interpretation: {
        type: 'string',
        description: 'Cómo has entendido el escenario, en una frase',
      },
      cards: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            direction: { type: 'string', enum: ['up', 'down'] },
            reason: { type: 'string' },
            reliability: { type: 'string', enum: ['confirmado', 'probable', 'posible'] },
            query: { type: 'string' },
          },
          required: ['name', 'direction', 'reason', 'reliability', 'query'],
        },
      },
    },
    required: ['interpretation', 'cards'],
  },
};

export interface ScenarioCard {
  name: string;
  cardId: string;
  direction: 'up' | 'down';
  reason: string;
  reliability: 'confirmado' | 'probable' | 'posible';
  query: string;
  cardmarketCents: number | null;
  platformAvgCents: number | null;
}

export interface Scenario {
  id: number;
  createdAt: string;
  input: string;
  interpretation: string;
  queries: string[];
  toolsUsed: Array<{ name: string; input: Record<string, unknown> }>;
  cards: ScenarioCard[];
  discarded: Array<{ name: string; why: string }>;
  costCents: number | null;
}

export async function runScenario(
  db: Db,
  opts: {
    text: string;
    apiKey: string | undefined;
    budget: Budget;
    events?: StreamEvents;
    fetchImpl?: typeof fetch;
  },
): Promise<Scenario> {
  if (!opts.text.trim()) throw new Error('Describe el escenario.');
  assertWithinBudget(opts.budget, estimateCents(db, opts.budget.model, 'scenario'));
  const ctx: ToolContext = { db, fetchImpl: opts.fetchImpl, queries: [] };
  const result = await runStreamingToolLoop({
    apiKey: opts.apiKey as string,
    model: opts.budget.model,
    system: SCENARIO_SYSTEM,
    messages: [{ role: 'user', content: opts.text.trim() }],
    tools: [TOOL_DEFS.search_scryfall, TOOL_DEFS.get_card_prices, SCENARIO_TOOL].filter(
      Boolean,
    ) as (typeof SCENARIO_TOOL)[],
    finalTool: 'submit_scenario',
    execute: (name, input) => executeTool(ctx, name, input),
    events: opts.events,
    maxRounds: 6,
    maxTokens: 2500,
    fetchImpl: opts.fetchImpl,
  });
  const usage = recordUsage(
    db,
    'scenario',
    opts.budget.model,
    result.inputTokens,
    result.outputTokens,
  );
  const raw = Array.isArray(result.final?.input.cards)
    ? (result.final?.input.cards as Array<Record<string, unknown>>)
    : [];
  const cards: ScenarioCard[] = [];
  const discarded: Scenario['discarded'] = [];
  for (const c of raw) {
    const name = String(c.name ?? '');
    const query = String(c.query ?? '');
    // Evidencia obligatoria: la búsqueda citada debe haberse ejecutado y la carta debe existir.
    if (!ctx.queries.includes(query)) {
      discarded.push({ name, why: 'cita una búsqueda que no se hizo' });
      continue;
    }
    const p = priceByName(db, name);
    if (!p.cardId) {
      discarded.push({ name, why: 'no está en el catálogo' });
      continue;
    }
    cards.push({
      name,
      cardId: p.cardId,
      direction: c.direction === 'down' ? 'down' : 'up',
      reason: String(c.reason ?? ''),
      reliability: (['confirmado', 'probable', 'posible'] as const).includes(
        c.reliability as 'posible',
      )
        ? (c.reliability as ScenarioCard['reliability'])
        : 'posible',
      query,
      cardmarketCents: p.cardmarketCents,
      platformAvgCents: p.platformAvgCents,
    });
  }
  const interpretation = {
    text: String(result.final?.input.interpretation ?? ''),
    queries: ctx.queries,
    toolsUsed: result.toolsUsed,
  };
  const id = Number(
    db
      .prepare(
        'INSERT INTO scenarios (created_at, input_text, interpretation, results, ai_usage_id) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        new Date().toISOString(),
        opts.text.trim(),
        JSON.stringify(interpretation),
        JSON.stringify({ cards, discarded }),
        usage.id,
      ).lastInsertRowid,
  );
  return getScenario(db, id) as Scenario;
}

export function getScenario(db: Db, id: number): Scenario | null {
  const r = db
    .prepare(
      'SELECT s.*, u.cost_micro_usd FROM scenarios s LEFT JOIN ai_usage u ON u.id = s.ai_usage_id WHERE s.id = ?',
    )
    .get(id) as
    | {
        id: number;
        created_at: string;
        input_text: string;
        interpretation: string;
        results: string;
        cost_micro_usd: number | null;
      }
    | undefined;
  if (!r) return null;
  const i = JSON.parse(r.interpretation) as {
    text: string;
    queries: string[];
    toolsUsed: Scenario['toolsUsed'];
  };
  const res = JSON.parse(r.results) as { cards: ScenarioCard[]; discarded: Scenario['discarded'] };
  return {
    id: r.id,
    createdAt: r.created_at,
    input: r.input_text,
    interpretation: i.text,
    queries: i.queries,
    toolsUsed: i.toolsUsed,
    cards: res.cards,
    discarded: res.discarded,
    costCents:
      r.cost_micro_usd === null ? null : microUsdToEurCents(r.cost_micro_usd, usdPerEur(db)),
  };
}

export function listScenarios(db: Db): Array<{ id: number; createdAt: string; input: string }> {
  return (
    db
      .prepare('SELECT id, created_at, input_text FROM scenarios ORDER BY id DESC LIMIT 50')
      .all() as Array<{ id: number; created_at: string; input_text: string }>
  ).map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    input: r.input_text,
  }));
}

/** Convierte las cartas de un escenario en predicciones (APP-15) para medir su acierto. */
export function scenarioToPredictions(
  db: Db,
  id: number,
  horizonWeeks = 6,
  thresholdBp = 1000,
): number {
  const s = getScenario(db, id);
  if (!s) throw new Error('Escenario no encontrado.');
  if (![2, 6, 12, 26].includes(horizonWeeks)) throw new Error('Horizonte no válido.');
  const price = currentPriceGetter(db);
  const exists = db.prepare(
    "SELECT 1 FROM predictions WHERE origin = 'scenario' AND origin_ref = ? AND card_id = ? AND horizon_weeks = ?",
  );
  const insert = db.prepare(
    `INSERT INTO predictions (created_at, origin, origin_ref, card_id, finish, horizon_weeks, direction, threshold_pct_bp,
       probability, reliability, rationale, price_at_creation_cents, due_at)
     VALUES (?, 'scenario', ?, ?, 'nonfoil', ?, ?, ?, NULL, ?, ?, ?, ?)`,
  );
  const now = new Date();
  let n = 0;
  db.transaction(() => {
    for (const c of s.cards) {
      const p = refPrice(price(c.cardId, 'nonfoil'));
      if (p === null || exists.get(id, c.cardId, horizonWeeks)) continue;
      insert.run(
        now.toISOString(),
        id,
        c.cardId,
        horizonWeeks,
        c.direction,
        thresholdBp,
        c.reliability,
        JSON.stringify({ reason: c.reason, query: c.query, scenario: s.input }),
        p,
        new Date(now.getTime() + horizonWeeks * 7 * 86_400_000).toISOString(),
      );
      n++;
    }
  })();
  return n;
}
