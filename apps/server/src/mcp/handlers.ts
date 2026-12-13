import { makeToolExecutor } from '../ai/explain.js';
import { executeTool, priceByName } from '../ai/tools.js';
import { getCard, getPrintings, searchCardNames } from '../catalog/search.js';
import { computeTotals, listCollection } from '../collection/service.js';
import type { Db } from '../db/connection.js';
import { findMovers, type WindowDays } from '../movers/service.js';
import { listPlatforms, netIncome } from '../platforms/service.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';
import { dashboard, listTrades, recordTrade, type TradeInput } from '../simulations/service.js';
import { predictionStats } from '../speculation/service.js';
import {
  findUnverifiedNumbers,
  getSummary,
  listSummaries,
  type Narrative,
} from '../summaries/service.js';
import { archetypeTrends, cardUsageSeries, risingCommanderCards } from '../usage/service.js';

// Herramientas del conector MCP (APP-19). Funciones puras sobre la base de datos: las registra index.ts.
// Las de lectura devuelven JSON compacto (euros en céntimos convertidos a euros con 2 decimales, fechas ISO)
// y recortado para no saturar el contexto de Claude. Las de escritura validan antes de guardar.

type Finish = 'nonfoil' | 'foil' | 'etched';
export type Reliability = 'confirmado' | 'probable' | 'posible';

export class ToolInputError extends Error {}

const eur = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? null : Math.round(cents) / 100;

/** Resuelve una carta por id de Scryfall o por nombre exacto (edición normal más barata con precio). */
export function resolveCard(
  db: Db,
  ref: { cardId?: string; name?: string },
): { cardId: string; name: string } {
  if (ref.cardId) {
    const c = getCard(db, ref.cardId);
    if (!c) throw new ToolInputError(`No existe ninguna carta con id ${ref.cardId}.`);
    return { cardId: c.id, name: c.name };
  }
  if (ref.name) {
    const p = priceByName(db, ref.name);
    if (!p.cardId) {
      const suggestions = searchCardNames(db, ref.name, 5).map((m) => m.name);
      throw new ToolInputError(
        `No encuentro «${ref.name}» por nombre exacto en inglés.${suggestions.length ? ` Quizá: ${suggestions.join(', ')}.` : ''}`,
      );
    }
    return { cardId: p.cardId, name: (getCard(db, p.cardId) as { name: string }).name };
  }
  throw new ToolInputError('Indica cardId o name.');
}

export function searchCards(db: Db, query: string, limit = 10) {
  return searchCardNames(db, query, Math.min(25, limit)).map((m) => ({
    oracleId: m.oracleId,
    name: m.name,
    kind: m.kind,
  }));
}

export function cardDetails(db: Db, ref: { cardId?: string; name?: string }, historyDays = 90) {
  const { cardId } = resolveCard(db, ref);
  const card = getCard(db, cardId) as NonNullable<ReturnType<typeof getCard>>;
  const price = currentPriceGetter(db);
  const run = makeToolExecutor(db, cardId, 'nonfoil', 30);
  const info = run('get_card_info', {}) as Record<string, unknown>;
  const finishes = (['nonfoil', 'foil', 'etched'] as const)
    .map((f) => ({ finish: f, ...price(cardId, f) }))
    .filter((p) => p.cardmarketCents !== null || p.platformAvgCents !== null)
    .map((p) => ({
      finish: p.finish,
      cardmarket: eur(p.cardmarketCents),
      average: eur(p.platformAvgCents),
      date: p.date,
    }));
  const history = (
    run('get_price_history', { days: Math.min(200, historyDays) }) as Array<{
      date: string;
      cardmarket: number | null;
      average: number | null;
    }>
  )
    .filter((_, i, a) => a.length <= 30 || i % Math.ceil(a.length / 30) === 0 || i === a.length - 1)
    .map((h) => ({ date: h.date, cardmarket: eur(h.cardmarket), average: eur(h.average) }));
  return {
    cardId,
    name: card.name,
    set: card.setCode,
    setName: card.setName,
    collectorNumber: card.collectorNumber,
    rarity: card.rarity,
    pricesEur: finishes,
    historyNonfoilEur: history,
    usage: cardUsageSeries(db, card.oracleId).slice(-10),
    catalog: info,
    printings: getPrintings(db, card.oracleId)
      .filter((p) => p.lang === 'en')
      .slice(0, 30)
      .map((p) => ({
        cardId: p.id,
        set: p.setCode,
        number: p.collectorNumber,
        releasedAt: p.releasedAt,
      })),
  };
}

export function collectionSummary(
  db: Db,
  opts: { query?: string; sort?: 'value' | 'gain' | 'name'; limit?: number },
) {
  const items = listCollection(db, { q: opts.query, sort: opts.sort ?? 'value' });
  const t = computeTotals(items);
  return {
    totals: {
      cards: t.cards,
      entries: t.entries,
      valueCardmarketEur: eur(t.valueCardmarketCents),
      valueAverageEur: eur(t.valueAverageCents),
      unpricedCards: t.unpricedCards,
      costEur: eur(t.costCents),
      gainCardmarketEur: eur(t.gainCardmarketCents),
    },
    items: items.slice(0, Math.min(100, opts.limit ?? 30)).map((i) => ({
      cardId: i.cardId,
      name: i.name,
      set: i.setCode,
      finish: i.finish,
      condition: i.condition,
      language: i.language,
      quantity: i.quantity,
      cardmarket: eur(i.cardmarketCents),
      average: eur(i.platformAvgCents),
      purchase: eur(i.purchasePriceCents),
      gain: eur(i.gainCardmarketCents),
    })),
  };
}

export function movers(
  db: Db,
  opts: { windowDays: WindowDays; scope: 'market' | 'collection'; minEur: number; limit: number },
) {
  const r = findMovers(db, {
    windowDays: opts.windowDays,
    scope: opts.scope,
    minCents: Math.round(opts.minEur * 100),
    limit: Math.min(50, opts.limit),
  });
  const slim = (m: (typeof r.up)[number]) => ({
    cardId: m.cardId,
    name: m.name,
    set: m.setCode,
    finish: m.finish,
    fromEur: eur(m.fromCents),
    toEur: eur(m.toCents),
    changePct: m.changeBasisPoints / 100,
    basis: m.basis,
    fromDate: m.fromDate,
    inCollection: m.inCollection,
  });
  return {
    windowDays: r.windowDays,
    latestDate: r.latestDate,
    enoughHistory: r.enoughHistory,
    up: r.up.map(slim),
    down: r.down.map(slim),
  };
}

export function trends(db: Db, days: number) {
  const rising = risingCommanderCards(db, { days, maxRank: 5000, limit: 30 });
  return { commanderRising: rising, archetypes: archetypeTrends(db).slice(0, 30) };
}

export function simulationsAndPredictions(db: Db) {
  const trades = listTrades(db);
  return {
    dashboard: dashboard(trades),
    trades: trades.slice(0, 30).map((t) => ({
      id: t.id,
      side: t.side,
      name: t.name,
      quantity: t.quantity,
      priceEur: eur(t.priceCents),
      platform: t.platformName,
      strategy: t.strategy,
      reason: t.reason,
      evaluations: t.evaluations.map((e) => ({
        weeks: e.horizonWeeks,
        marketEur: eur(e.marketPriceCents),
        netEur: eur(e.netResultCents),
        controlNetEur: eur(e.controlNetResultCents),
      })),
    })),
    predictions: predictionStats(db),
  };
}

export function platformFees(db: Db) {
  return listPlatforms(db).map((p) => ({
    id: p.id,
    name: p.name,
    commissionPct: p.commissionBp / 100,
    commissionCapEur: eur(p.commissionCapCents),
    paymentPct: p.paymentFeeBp / 100,
    paymentFixedEur: eur(p.paymentFixedCents),
    shippingEur: eur(p.shippingCents),
    usableFromSpain: p.usableFromSpain,
    verifiedAt: p.verifiedAt,
    stale: p.stale,
  }));
}

export function netForSale(db: Db, platformId: string, unitPricesEur: number[]) {
  const p = listPlatforms(db).find((x) => x.id === platformId);
  if (!p) throw new ToolInputError(`Plataforma desconocida: ${platformId}. Usa get_platform_fees.`);
  const n = netIncome(
    p,
    unitPricesEur.map((u) => Math.round(u * 100)),
  );
  return Object.fromEntries(Object.entries(n).map(([k, v]) => [k.replace('Cents', 'Eur'), eur(v)]));
}

export function summaries(db: Db, id?: number) {
  if (id !== undefined) {
    const s = getSummary(db, id);
    if (!s) throw new ToolInputError('Resumen no encontrado.');
    return s;
  }
  return listSummaries(db, 10).map((s) => ({
    id: s.id,
    period: s.period,
    from: s.periodStart,
    to: s.periodEnd,
    hasAnalysis: Boolean(s.narrative),
  }));
}

export async function scryfallSearch(
  db: Db,
  query: string,
  queries: string[],
  fetchImpl?: typeof fetch,
) {
  return executeTool({ db, queries, fetchImpl }, 'search_scryfall', { query });
}

// ---------------------------------------------------------------------------
// Escritura
// ---------------------------------------------------------------------------

export interface HypothesisInput {
  claim: string;
  evidence: string[];
  reliability: Reliability;
}

function cleanHypotheses(list: HypothesisInput[]): HypothesisInput[] {
  return list
    .filter((h) => h.claim?.trim())
    .map((h) => {
      const evidence = (h.evidence ?? []).map((e) => e.trim()).filter(Boolean);
      // Sin evidencia, una hipótesis no puede pasar de «posible».
      return {
        claim: h.claim.trim(),
        evidence,
        reliability: evidence.length ? h.reliability : 'posible',
      };
    });
}

export function saveExplanation(
  db: Db,
  input: {
    cardId?: string;
    name?: string;
    finish?: Finish;
    windowDays: number;
    changePct: number;
    noClearExplanation: boolean;
    hypotheses: HypothesisInput[];
    sources?: string[];
  },
) {
  const { cardId, name } = resolveCard(db, input);
  const hypotheses = cleanHypotheses(input.hypotheses);
  const id = Number(
    db
      .prepare(
        `INSERT INTO explanations (card_id, finish, window_days, change_pct_bp, created_at, hypotheses, tools_used, ai_usage_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        cardId,
        input.finish ?? 'nonfoil',
        input.windowDays,
        Math.round(input.changePct * 100),
        new Date().toISOString(),
        JSON.stringify({
          noClearExplanation: input.noClearExplanation || hypotheses.length === 0,
          hypotheses,
        }),
        JSON.stringify([{ name: 'claude-mcp', sources: input.sources ?? [] }]),
      ).lastInsertRowid,
  );
  return { saved: true, explanationId: id, card: name, hypotheses: hypotheses.length };
}

export function saveScenario(
  db: Db,
  input: {
    scenario: string;
    interpretation: string;
    searches: string[];
    cards: Array<{
      name: string;
      direction: 'up' | 'down';
      reason: string;
      reliability: Reliability;
      evidence: string;
    }>;
  },
) {
  const price = currentPriceGetter(db);
  const cards: unknown[] = [];
  const discarded: Array<{ name: string; why: string }> = [];
  for (const c of input.cards) {
    if (!c.evidence?.trim()) {
      discarded.push({ name: c.name, why: 'sin evidencia' });
      continue;
    }
    const p = priceByName(db, c.name);
    if (!p.cardId) {
      discarded.push({ name: c.name, why: 'no está en el catálogo' });
      continue;
    }
    const now = price(p.cardId, 'nonfoil');
    cards.push({
      name: c.name,
      cardId: p.cardId,
      direction: c.direction,
      reason: c.reason,
      reliability: c.reliability,
      query: c.evidence.trim(),
      cardmarketCents: now.cardmarketCents,
      platformAvgCents: now.platformAvgCents,
    });
  }
  const id = Number(
    db
      .prepare(
        'INSERT INTO scenarios (created_at, input_text, interpretation, results, ai_usage_id) VALUES (?, ?, ?, ?, NULL)',
      )
      .run(
        new Date().toISOString(),
        input.scenario.trim(),
        JSON.stringify({
          text: input.interpretation,
          queries: input.searches,
          toolsUsed: [{ name: 'claude-mcp', input: {} }],
        }),
        JSON.stringify({ cards, discarded }),
      ).lastInsertRowid,
  );
  return { saved: true, scenarioId: id, cards: cards.length, discarded };
}

export interface SimulationToolInput {
  cardId?: string;
  name?: string;
  side: 'buy' | 'sell';
  finish: Finish;
  quantity: number;
  priceEur: number;
  platformId: string;
  strategy?: string;
  reason: string;
}

export function createSimulation(db: Db, input: SimulationToolInput) {
  const { cardId, name } = resolveCard(db, input);
  const trade: TradeInput = {
    side: input.side,
    cardId,
    finish: input.finish,
    quantity: input.quantity,
    priceCents: Math.round(input.priceEur * 100),
    platformId: input.platformId,
    strategy: input.strategy ?? null,
    reason: input.reason,
  };
  const id = recordTrade(db, trade);
  return {
    saved: true,
    simulationId: id,
    card: name,
    note: 'Registrada e inmutable; se evaluará a las 2, 6 y 12 semanas.',
  };
}

export function savePrediction(
  db: Db,
  input: {
    cardId?: string;
    name?: string;
    horizonWeeks: 2 | 6 | 12 | 26;
    direction: 'up' | 'down' | 'flat';
    thresholdPct: number;
    reliability: Reliability;
    reason: string;
    probability?: number;
  },
) {
  const { cardId, name } = resolveCard(db, input);
  const start = refPrice(currentPriceGetter(db)(cardId, 'nonfoil'));
  if (start === null)
    throw new ToolInputError(`${name} no tiene precio guardado: actualiza precios antes.`);
  const now = new Date();
  const id = Number(
    db
      .prepare(
        `INSERT INTO predictions (created_at, origin, origin_ref, card_id, finish, horizon_weeks, direction, threshold_pct_bp,
           probability, reliability, rationale, price_at_creation_cents, due_at)
         VALUES (?, 'chat', NULL, ?, 'nonfoil', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        now.toISOString(),
        cardId,
        input.horizonWeeks,
        input.direction,
        Math.round(input.thresholdPct * 100),
        input.probability ?? null,
        input.reliability,
        JSON.stringify({ reason: input.reason, source: 'claude-mcp' }),
        start,
        new Date(now.getTime() + input.horizonWeeks * 7 * 86_400_000).toISOString(),
      ).lastInsertRowid,
  );
  return { saved: true, predictionId: id, card: name, startPriceEur: eur(start) };
}

export function saveSummaryAnalysis(
  db: Db,
  input: {
    summaryId: number;
    text: string;
    recommendations: Array<{
      cardId?: string;
      name?: string;
      action: 'comprar' | 'vender' | 'mantener';
      reason: string;
      horizonWeeks: 2 | 6 | 12 | 26;
      risks: string[];
      reliability: Reliability;
    }>;
  },
) {
  const s = getSummary(db, input.summaryId);
  if (!s) throw new ToolInputError('Resumen no encontrado.');
  const recommendations: Narrative['recommendations'] = [];
  for (const r of input.recommendations) {
    const { cardId, name } = resolveCard(db, r);
    const dir = r.action === 'comprar' ? 'up' : r.action === 'vender' ? 'down' : 'flat';
    let predictionId: number | null = null;
    try {
      predictionId = savePrediction(db, {
        cardId,
        horizonWeeks: r.horizonWeeks,
        direction: dir,
        thresholdPct: 10,
        reliability: r.reliability,
        reason: r.reason,
      }).predictionId;
    } catch {
      predictionId = null;
    }
    recommendations.push({
      cardId,
      name,
      action: r.action,
      reason: r.reason,
      horizonWeeks: r.horizonWeeks,
      risks: r.risks,
      reliability: r.reliability,
      predictionId,
    });
  }
  const narrative: Narrative = {
    text: input.text.trim(),
    recommendations,
    unverifiedNumbers: findUnverifiedNumbers(
      `${input.text} ${recommendations.map((r) => r.reason).join(' ')}`,
      s.data,
    ),
    costCents: null,
  };
  db.prepare('UPDATE summaries SET narrative = ? WHERE id = ?').run(
    JSON.stringify(narrative),
    s.id,
  );
  return {
    saved: true,
    summaryId: s.id,
    recommendations: recommendations.length,
    unverifiedNumbers: narrative.unverifiedNumbers,
  };
}
