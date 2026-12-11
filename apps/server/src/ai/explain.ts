import type { Db } from '../db/connection.js';
import { findMovers } from '../movers/service.js';
import { dateFromDay, FINISH_CODE } from '../prices/compute.js';
import { cardUsageSeries } from '../usage/service.js';
import { runToolLoop, type ToolDef } from './anthropic.js';
import {
  assertWithinBudget,
  type Budget,
  costMicroUsd,
  microUsdToEurCents,
  recordUsage,
  usdPerEur,
} from './budget.js';

// «Posible explicación» de una variación de precio (APP-09). Solo se ejecuta por orden directa (D3).
// El modelo consulta datos locales con herramientas y entrega hipótesis con evidencia y fiabilidad.

type Finish = 'nonfoil' | 'foil' | 'etched';
export type Reliability = 'confirmado' | 'probable' | 'posible';

export interface Hypothesis {
  claim: string;
  evidence: string[];
  reliability: Reliability;
}

export interface Explanation {
  id: number;
  cardId: string;
  finish: Finish;
  windowDays: number;
  changeBasisPoints: number;
  createdAt: string;
  noClearExplanation: boolean;
  hypotheses: Hypothesis[];
  toolsUsed: string[];
  model: string | null;
  costCents: number | null;
}

/** Tokens previstos para una explicación (5 rondas como máximo con resultados de herramientas pequeños). */
const ESTIMATE = { inputTokens: 20_000, outputTokens: 2_000 };

export function estimateExplanationCents(db: Db, model: string): number {
  return microUsdToEurCents(
    costMicroUsd(model, ESTIMATE.inputTokens, ESTIMATE.outputTokens),
    usdPerEur(db),
  );
}

const SYSTEM = `Eres un analista del mercado de cartas de Magic: The Gathering. Explicas por qué ha cambiado el precio de una carta.
Reglas:
- Usa las herramientas para obtener datos. Todas las cifras que cites deben salir de sus resultados; no inventes números ni fechas.
- Nunca presentes una hipótesis como un hecho. Cada hipótesis lleva evidencia concreta y una fiabilidad:
  "confirmado" solo si los datos lo demuestran directamente (por ejemplo, un cambio de legalidad o una reimpresión anunciada en el catálogo),
  "probable" si varios datos apuntan a ello, "posible" si es plausible pero con poca evidencia.
- Si los datos no permiten explicar el cambio, marca noClearExplanation = true y no fuerces hipótesis.
- No tienes acceso a noticias ni a internet: dilo si una explicación dependería de ellas.
- Escribe en español, frases cortas. Entrega la respuesta con la herramienta submit_explanation.`;

const TOOLS: ToolDef[] = [
  {
    name: 'get_price_history',
    description:
      'Historial diario de los dos precios (Cardmarket y media de plataformas, en céntimos de euro) de la carta.',
    input_schema: {
      type: 'object',
      properties: { days: { type: 'integer', description: 'Días hacia atrás (máximo 200)' } },
      required: ['days'],
    },
  },
  {
    name: 'get_card_info',
    description:
      'Datos de catálogo de la carta: tipo, rareza, lista reservada, legalidad por formato (incluye prohibiciones) y todas sus ediciones con fecha (las fechas futuras son reimpresiones ya anunciadas).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_market_context',
    description:
      'Cómo se han movido en la misma ventana otras cartas de la misma edición y el mercado en general (mediana de variación), para distinguir un movimiento propio de uno general.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_usage_trend',
    description:
      'Serie de uso de la carta (APP-12): rango de popularidad en Commander según EDHREC vía Scryfall (más bajo = más popular) y datos de mazos importados a mano, con fecha y fuente.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'submit_explanation',
    description: 'Entrega la explicación final.',
    input_schema: {
      type: 'object',
      properties: {
        noClearExplanation: { type: 'boolean' },
        hypotheses: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              claim: { type: 'string' },
              evidence: { type: 'array', items: { type: 'string' } },
              reliability: { type: 'string', enum: ['confirmado', 'probable', 'posible'] },
            },
            required: ['claim', 'evidence', 'reliability'],
          },
        },
      },
      required: ['noClearExplanation', 'hypotheses'],
    },
  },
];

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2
    ? (s[mid] as number)
    : Math.round(((s[mid - 1] as number) + (s[mid] as number)) / 2);
}

export function makeToolExecutor(db: Db, cardId: string, finish: Finish, windowDays: number) {
  return (name: string, input: Record<string, unknown>): unknown => {
    if (name === 'get_price_history') {
      const days = Math.min(200, Math.max(1, Number(input.days) || windowDays));
      const rows = db
        .prepare(
          `SELECT ph.day, ph.cardmarket_cents, ph.platform_avg_cents FROM price_history ph
           JOIN card_keys k ON k.key = ph.card_key
           WHERE k.card_id = ? AND ph.finish = ?
             AND ph.day >= (SELECT MAX(day) FROM price_history) - ? ORDER BY ph.day`,
        )
        .all(cardId, FINISH_CODE[finish], days) as Array<{
        day: number;
        cardmarket_cents: number | null;
        platform_avg_cents: number | null;
      }>;
      return rows.map((r) => ({
        date: dateFromDay(r.day),
        cardmarket: r.cardmarket_cents,
        average: r.platform_avg_cents,
      }));
    }
    if (name === 'get_card_info') {
      const c = db
        .prepare(
          'SELECT oracle_id, name, type_line, rarity, reserved, legalities, set_code, set_name, released_at FROM cards WHERE id = ?',
        )
        .get(cardId) as Record<string, string | number> | undefined;
      if (!c) return { error: 'Carta no encontrada' };
      const printings = db
        .prepare(
          `SELECT set_code, set_name, collector_number, released_at FROM cards
           WHERE oracle_id = ? AND lang = 'en' ORDER BY released_at`,
        )
        .all(c.oracle_id);
      return {
        name: c.name,
        typeLine: c.type_line,
        rarity: c.rarity,
        reservedList: c.reserved === 1,
        legalities: JSON.parse(String(c.legalities)),
        thisPrinting: { set: c.set_code, setName: c.set_name, releasedAt: c.released_at },
        today: new Date().toISOString().slice(0, 10),
        printings,
      };
    }
    if (name === 'get_market_context') {
      const window = (windowDays === 30 || windowDays === 180 ? windowDays : 7) as 7 | 30 | 180;
      const all = findMovers(db, {
        windowDays: window,
        scope: 'market',
        minCents: 100,
        limit: 100_000,
      });
      const movers = [...all.up, ...all.down];
      const set = (
        db.prepare('SELECT set_code FROM cards WHERE id = ?').get(cardId) as
          | { set_code: string }
          | undefined
      )?.set_code;
      const sameSet = movers.filter((m) => m.setCode === set && m.cardId !== cardId);
      return {
        windowDays: window,
        marketMedianChangeBasisPoints: median(movers.map((m) => m.changeBasisPoints)),
        cardsCompared: movers.length,
        sameSetMedianChangeBasisPoints: median(sameSet.map((m) => m.changeBasisPoints)),
        sameSetCardsCompared: sameSet.length,
        sameSetTopMovers: sameSet
          .sort((a, b) => Math.abs(b.changeBasisPoints) - Math.abs(a.changeBasisPoints))
          .slice(0, 5)
          .map((m) => ({ name: m.name, changeBasisPoints: m.changeBasisPoints })),
      };
    }
    if (name === 'get_usage_trend') {
      const c = db.prepare('SELECT oracle_id FROM cards WHERE id = ?').get(cardId) as
        | { oracle_id: string }
        | undefined;
      const series = c ? cardUsageSeries(db, c.oracle_id) : [];
      return series.length
        ? series.slice(-30)
        : { note: 'Sin datos de uso guardados para esta carta.' };
    }
    return { error: `Herramienta desconocida: ${name}` };
  };
}

function sanitize(input: Record<string, unknown> | undefined): {
  none: boolean;
  hypotheses: Hypothesis[];
} {
  const raw = Array.isArray(input?.hypotheses) ? (input?.hypotheses as unknown[]) : [];
  const hypotheses = raw
    .map((h) => h as Partial<Hypothesis>)
    .filter((h) => typeof h.claim === 'string' && h.claim.trim() !== '')
    .map((h) => ({
      claim: String(h.claim).trim(),
      evidence: Array.isArray(h.evidence)
        ? h.evidence.map(String).filter((e) => e.trim() !== '')
        : [],
      // Cualquier valor no reconocido baja a la fiabilidad más prudente.
      reliability: (['confirmado', 'probable', 'posible'] as const).includes(
        h.reliability as Reliability,
      )
        ? (h.reliability as Reliability)
        : 'posible',
    }))
    // Una hipótesis sin evidencia no puede ser más que «posible».
    .map((h) => (h.evidence.length === 0 ? { ...h, reliability: 'posible' as const } : h));
  return { none: input?.noClearExplanation === true || hypotheses.length === 0, hypotheses };
}

export async function explainMove(
  db: Db,
  opts: {
    apiKey: string | undefined;
    budget: Budget;
    cardId: string;
    finish: Finish;
    windowDays: number;
    changeBasisPoints: number;
    fetchImpl?: typeof fetch;
  },
): Promise<Explanation> {
  const card = db.prepare('SELECT name, set_name FROM cards WHERE id = ?').get(opts.cardId) as
    | { name: string; set_name: string }
    | undefined;
  if (!card) throw new Error('Carta no encontrada.');
  const model = opts.budget.model;
  assertWithinBudget(opts.budget, estimateExplanationCents(db, model));

  const pct = (opts.changeBasisPoints / 100).toFixed(1);
  const loop = await runToolLoop({
    apiKey: opts.apiKey as string,
    model,
    system: SYSTEM,
    prompt: `Carta: ${card.name} (${card.set_name}), acabado ${opts.finish}. Variación de ${pct} % en ${opts.windowDays} días. ¿Qué puede explicarla?`,
    tools: TOOLS,
    finalTool: 'submit_explanation',
    execute: makeToolExecutor(db, opts.cardId, opts.finish, opts.windowDays),
    fetchImpl: opts.fetchImpl,
  });

  const usage = recordUsage(db, 'explain', model, loop.inputTokens, loop.outputTokens);
  const { none, hypotheses } = sanitize(loop.final?.input);
  const createdAt = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO explanations (card_id, finish, window_days, change_pct_bp, created_at, hypotheses, tools_used, ai_usage_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.cardId,
      opts.finish,
      opts.windowDays,
      opts.changeBasisPoints,
      createdAt,
      JSON.stringify({ noClearExplanation: none, hypotheses }),
      JSON.stringify(loop.toolsUsed),
      usage.id,
    );
  return listExplanations(db, opts.cardId, opts.finish).find(
    (e) => e.id === Number(res.lastInsertRowid),
  ) as Explanation;
}

export function listExplanations(db: Db, cardId: string, finish: Finish): Explanation[] {
  const rate = usdPerEur(db);
  return (
    db
      .prepare(
        `SELECT e.*, u.model, u.cost_micro_usd FROM explanations e LEFT JOIN ai_usage u ON u.id = e.ai_usage_id
         WHERE e.card_id = ? AND e.finish = ? ORDER BY e.id DESC`,
      )
      .all(cardId, finish) as Array<{
      id: number;
      card_id: string;
      finish: Finish;
      window_days: number;
      change_pct_bp: number;
      created_at: string;
      hypotheses: string;
      tools_used: string;
      model: string | null;
      cost_micro_usd: number | null;
    }>
  ).map((r) => {
    const parsed = JSON.parse(r.hypotheses) as {
      noClearExplanation: boolean;
      hypotheses: Hypothesis[];
    };
    return {
      id: r.id,
      cardId: r.card_id,
      finish: r.finish,
      windowDays: r.window_days,
      changeBasisPoints: r.change_pct_bp,
      createdAt: r.created_at,
      noClearExplanation: parsed.noClearExplanation,
      hypotheses: parsed.hypotheses,
      toolsUsed: JSON.parse(r.tools_used) as string[],
      model: r.model,
      costCents: r.cost_micro_usd === null ? null : microUsdToEurCents(r.cost_micro_usd, rate),
    };
  });
}
