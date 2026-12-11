import { normalizeName } from '../catalog/normalize.js';
import { listCollection } from '../collection/service.js';
import type { Db } from '../db/connection.js';
import { HTTP_HEADERS } from '../net/http.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';
import { dashboard, listTrades } from '../simulations/service.js';
import { predictionStats } from '../speculation/service.js';
import { cardUsageSeries } from '../usage/service.js';
import type { ToolDef } from './anthropic.js';

// Herramientas del chat y de los escenarios (APP-17). Todas leen datos locales salvo la búsqueda en
// Scryfall, que usa su API pública respetando sus normas (cabeceras propias y pausa entre peticiones).

export const SCRYFALL_SEARCH_URL = 'https://api.scryfall.com/cards/search';

export const TOOL_DEFS: Record<string, ToolDef> = {
  get_collection: {
    name: 'get_collection',
    description:
      'Mi colección: totales y las cartas de más valor, con precio actual (Cardmarket y media) y plusvalía.',
    input_schema: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'Cartas a devolver (máx. 50)' } },
    },
  },
  get_card_prices: {
    name: 'get_card_prices',
    description:
      'Precio actual e historial (hasta 90 días) de una carta por su nombre exacto en inglés, con su uso en Commander.',
    input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  get_simulations: {
    name: 'get_simulations',
    description:
      'Mis simulaciones de compraventa con sus resultados, y el acierto de las predicciones guardadas por origen.',
    input_schema: { type: 'object', properties: {} },
  },
  search_scryfall: {
    name: 'search_scryfall',
    description:
      'Busca cartas con la sintaxis de Scryfall (por ejemplo «o:"draw a card" t:creature f:commander» o «set:dsk r:mythic»). Devuelve nombres con su precio guardado en mi base.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
};

export interface ToolContext {
  db: Db;
  fetchImpl?: typeof fetch;
  /** Búsquedas de Scryfall hechas en esta conversación, para mostrarlas y justificar resultados. */
  queries: string[];
}

let lastScryfall = 0;

async function scryfallSearch(ctx: ToolContext, query: string): Promise<unknown> {
  ctx.queries.push(query);
  const names: string[] = [];
  let url: string | null =
    `${SCRYFALL_SEARCH_URL}?q=${encodeURIComponent(query)}&unique=cards&order=edhrec`;
  for (let page = 0; url && page < 2; page++) {
    const wait = 120 - (Date.now() - lastScryfall);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastScryfall = Date.now();
    const res: Response = await (ctx.fetchImpl ?? fetch)(url, { headers: HTTP_HEADERS });
    if (res.status === 404) break;
    if (!res.ok) throw new Error(`Scryfall respondió ${res.status}`);
    const body = (await res.json()) as {
      data: Array<{ name: string }>;
      has_more: boolean;
      next_page?: string;
      total_cards: number;
    };
    names.push(...body.data.map((c) => c.name));
    url = body.has_more && body.next_page ? body.next_page : null;
  }
  const top = names.slice(0, 60);
  return {
    query,
    total: names.length,
    cards: top.map((n) => ({ name: n, ...priceByName(ctx.db, n) })),
  };
}

/** Precio actual de la edición normal más barata con precio de una carta, por nombre. */
export function priceByName(
  db: Db,
  name: string,
): { cardId: string | null; cardmarketCents: number | null; platformAvgCents: number | null } {
  const norm = normalizeName(name);
  const oracle = db
    .prepare("SELECT oracle_id FROM card_names WHERE norm_name = ? AND kind = 'card'")
    .get(norm) as { oracle_id: string } | undefined;
  if (!oracle) return { cardId: null, cardmarketCents: null, platformAvgCents: null };
  const price = currentPriceGetter(db);
  const ids = db
    .prepare("SELECT id FROM cards WHERE oracle_id = ? AND lang = 'en'")
    .all(oracle.oracle_id) as Array<{ id: string }>;
  let best: {
    cardId: string;
    cardmarketCents: number | null;
    platformAvgCents: number | null;
  } | null = null;
  for (const { id } of ids) {
    const p = price(id, 'nonfoil');
    const v = refPrice(p);
    if (v === null) continue;
    if (!best || v < (refPrice(best) ?? Number.POSITIVE_INFINITY))
      best = {
        cardId: id,
        cardmarketCents: p.cardmarketCents,
        platformAvgCents: p.platformAvgCents,
      };
  }
  return best ?? { cardId: ids[0]?.id ?? null, cardmarketCents: null, platformAvgCents: null };
}

export async function executeTool(
  ctx: ToolContext,
  name: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const { db } = ctx;
  if (name === 'get_collection') {
    const items = listCollection(db, { sort: 'value' });
    const limit = Math.min(50, Math.max(1, Number(input.limit) || 20));
    const total = items.reduce(
      (s, i) => ({
        cards: s.cards + i.quantity,
        value: s.value + (i.cardmarketCents ?? 0) * i.quantity,
      }),
      { cards: 0, value: 0 },
    );
    return {
      totalCards: total.cards,
      valueCardmarketCents: total.value,
      top: items.slice(0, limit).map((i) => ({
        name: i.name,
        set: i.setCode,
        finish: i.finish,
        quantity: i.quantity,
        cardmarketCents: i.cardmarketCents,
        platformAvgCents: i.platformAvgCents,
        gainCents: i.gainCardmarketCents,
      })),
    };
  }
  if (name === 'get_card_prices') {
    const p = priceByName(db, String(input.name ?? ''));
    if (!p.cardId)
      return { error: 'No encuentro esa carta en el catálogo (usa el nombre exacto en inglés).' };
    const history = db
      .prepare(
        `SELECT ph.day, ph.cardmarket_cents, ph.platform_avg_cents FROM price_history ph JOIN card_keys k ON k.key = ph.card_key
         WHERE k.card_id = ? AND ph.finish = 0 ORDER BY ph.day DESC LIMIT 90`,
      )
      .all(p.cardId) as Array<{
      day: number;
      cardmarket_cents: number | null;
      platform_avg_cents: number | null;
    }>;
    const oracle = (
      db.prepare('SELECT oracle_id FROM cards WHERE id = ?').get(p.cardId) as { oracle_id: string }
    ).oracle_id;
    return {
      ...p,
      history: history
        .reverse()
        .filter((_, i, a) => i % 3 === 0 || i === a.length - 1)
        .map((h) => ({
          date: new Date(h.day * 86_400_000).toISOString().slice(0, 10),
          cardmarket: h.cardmarket_cents,
          average: h.platform_avg_cents,
        })),
      usage: cardUsageSeries(db, oracle).slice(-10),
    };
  }
  if (name === 'get_simulations') {
    const trades = listTrades(db);
    return {
      dashboard: dashboard(trades),
      trades: trades.slice(0, 20).map((t) => ({
        side: t.side,
        name: t.name,
        priceCents: t.priceCents,
        strategy: t.strategy,
        reason: t.reason,
        evaluations: t.evaluations,
      })),
      predictions: predictionStats(db).byOrigin,
    };
  }
  if (name === 'search_scryfall') return scryfallSearch(ctx, String(input.query ?? ''));
  return { error: `Herramienta desconocida: ${name}` };
}
