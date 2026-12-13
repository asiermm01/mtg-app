import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Db } from '../db/connection.js';
import * as h from './handlers.js';

// Servidor MCP de mtg-app (APP-19): da a Claude (app de escritorio o Claude Code) acceso a los datos
// locales de la app, sin coste de API. La IA corre con el plan de Claude del usuario.

export const INSTRUCTIONS = `Eres el analista de la app personal «mtg-app» de un jugador de Magic: The Gathering en España.
Enfoque de la app: organizar su colección y llegar a costear el hobby con compraventas sensatas; no maximizar ingresos.
Contexto: vende y compra en Cardmarket como particular; solo le interesan cartas de 1 € o más; los precios de la app están en euros (Cardmarket como referencia y media de plataformas como respaldo).
Reglas:
- Usa las herramientas de mtg-app para obtener datos y cita solo cifras que salgan de ellas o de fuentes web que enlaces.
- Separa datos de opinión y marca cada afirmación: [CONFIRMADO] si sale de los datos, [PROBABLE] o [POSIBLE] si es tu interpretación.
- Si los datos no dan la razón al usuario, díselo y explica por qué.
- Para noticias, prohibiciones, reimpresiones o spoilers usa tu búsqueda web y cita las fuentes.
- No das asesoramiento financiero personalizado: das análisis, riesgos (reimpresión, prohibición, liquidez, comisiones) y fiabilidad.
- Guarda en la app solo cuando el usuario lo pida o cuando la instrucción que pegó lo indique, usando las herramientas save_* o create_simulation. No guardes cartas sin evidencia.
Responde en español, de forma concisa.`;

const reliability = z.enum(['confirmado', 'probable', 'posible']);
const cardRef = {
  cardId: z
    .string()
    .optional()
    .describe('Id de Scryfall de la edición concreta (preferible si lo tienes)'),
  name: z
    .string()
    .optional()
    .describe('Nombre exacto en inglés; se usa la edición normal más barata con precio'),
};

function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

async function wrap(fn: () => unknown | Promise<unknown>) {
  try {
    return ok(await fn());
  } catch (err) {
    return { isError: true, content: [{ type: 'text' as const, text: (err as Error).message }] };
  }
}

export function createMcpServer(db: Db, opts: { fetchImpl?: typeof fetch } = {}): McpServer {
  const server = new McpServer(
    { name: 'mtg-app', version: '0.2.0' },
    { instructions: INSTRUCTIONS },
  );
  const queries: string[] = [];
  const read = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'search_cards',
    {
      title: 'Buscar cartas',
      description:
        'Busca cartas del catálogo local por nombre (tolera errores). Devuelve nombres y oracleId.',
      inputSchema: { query: z.string(), limit: z.number().int().min(1).max(25).optional() },
      annotations: read,
    },
    ({ query, limit }) => wrap(() => h.searchCards(db, query, limit)),
  );
  server.registerTool(
    'get_card',
    {
      title: 'Ficha de carta',
      description:
        'Precios actuales por acabado (EUR), historial de 90 días (edición normal), uso en Commander, legalidades, lista reservada y todas sus ediciones con fecha (las fechas futuras son reimpresiones anunciadas).',
      inputSchema: { ...cardRef, historyDays: z.number().int().min(7).max(200).optional() },
      annotations: read,
    },
    (a) => wrap(() => h.cardDetails(db, a, a.historyDays)),
  );
  server.registerTool(
    'get_collection',
    {
      title: 'Mi colección',
      description:
        'Totales de la colección (valor, coste, plusvalía) y sus cartas ordenadas por valor, plusvalía o nombre. Filtro opcional por nombre.',
      inputSchema: {
        query: z.string().optional(),
        sort: z.enum(['value', 'gain', 'name']).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: read,
    },
    (a) => wrap(() => h.collectionSummary(db, a)),
  );
  server.registerTool(
    'get_movers',
    {
      title: 'Mayores variaciones',
      description:
        'Subidas y bajadas porcentuales de precio en 7, 30 o 180 días, en todo el mercado o solo en la colección.',
      inputSchema: {
        windowDays: z.union([z.literal(7), z.literal(30), z.literal(180)]).default(7),
        scope: z.enum(['market', 'collection']).default('market'),
        minEur: z.number().min(0).default(2),
        limit: z.number().int().min(1).max(50).default(20),
      },
      annotations: read,
    },
    (a) => wrap(() => h.movers(db, a)),
  );
  server.registerTool(
    'get_trends',
    {
      title: 'Tendencias de uso',
      description:
        'Cartas que más suben en popularidad de Commander (rango EDHREC de Scryfall) y cuotas de arquetipos guardadas.',
      inputSchema: { days: z.union([z.literal(7), z.literal(30), z.literal(180)]).default(30) },
      annotations: read,
    },
    ({ days }) => wrap(() => h.trends(db, days)),
  );
  server.registerTool(
    'get_simulations',
    {
      title: 'Simulaciones y predicciones',
      description:
        'Panel de simulaciones de compraventa (neto, acierto, frente a carta de control), últimas operaciones y acierto de las predicciones por origen.',
      inputSchema: {},
      annotations: read,
    },
    () => wrap(() => h.simulationsAndPredictions(db)),
  );
  server.registerTool(
    'get_platform_fees',
    {
      title: 'Tarifas de plataformas',
      description:
        'Tarifas configuradas para vender (comisión, tope, cobro, envío) y si son prácticas desde España.',
      inputSchema: {},
      annotations: read,
    },
    () => wrap(() => h.platformFees(db)),
  );
  server.registerTool(
    'net_for_sale',
    {
      title: 'Ingreso neto de una venta',
      description:
        'Calcula lo que queda tras tarifas al vender unas cartas en un pedido de una plataforma.',
      inputSchema: {
        platformId: z.string(),
        unitPricesEur: z.array(z.number().positive()).min(1).max(200),
      },
      annotations: read,
    },
    ({ platformId, unitPricesEur }) => wrap(() => h.netForSale(db, platformId, unitPricesEur)),
  );
  server.registerTool(
    'get_summaries',
    {
      title: 'Resúmenes',
      description:
        'Sin id: lista de resúmenes (semana, mes, medio año). Con id: las cifras completas de ese resumen.',
      inputSchema: { id: z.number().int().optional() },
      annotations: read,
    },
    ({ id }) => wrap(() => h.summaries(db, id)),
  );
  server.registerTool(
    'search_scryfall',
    {
      title: 'Buscar en Scryfall',
      description:
        'Búsqueda con sintaxis de Scryfall (p. ej. «o:"draw a card" f:commander», «set:dsk r:mythic»). Devuelve nombres con su precio guardado en la app.',
      inputSchema: { query: z.string() },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ query }) => wrap(() => h.scryfallSearch(db, query, queries, opts.fetchImpl)),
  );

  server.registerTool(
    'save_explanation',
    {
      title: 'Guardar explicación',
      description:
        'Guarda en la app la posible explicación de una variación de precio. Cada hipótesis con evidencia concreta y fiabilidad; sin evidencia baja a «posible».',
      inputSchema: {
        ...cardRef,
        finish: z.enum(['nonfoil', 'foil', 'etched']).optional(),
        windowDays: z.number().int().min(1).max(365),
        changePct: z.number().describe('Variación en %, p. ej. -12.5'),
        noClearExplanation: z.boolean(),
        hypotheses: z.array(
          z.object({ claim: z.string(), evidence: z.array(z.string()), reliability }),
        ),
        sources: z.array(z.string()).optional().describe('URLs consultadas'),
      },
    },
    (a) => wrap(() => h.saveExplanation(db, a)),
  );
  server.registerTool(
    'save_scenario',
    {
      title: 'Guardar escenario',
      description:
        'Guarda un escenario (spoiler, prohibición, reimpresión) con las cartas afectadas. Cada carta necesita evidencia: la búsqueda de Scryfall o la fuente que la justifica.',
      inputSchema: {
        scenario: z.string(),
        interpretation: z.string(),
        searches: z.array(z.string()),
        cards: z
          .array(
            z.object({
              name: z.string(),
              direction: z.enum(['up', 'down']),
              reason: z.string(),
              reliability,
              evidence: z.string(),
            }),
          )
          .max(30),
      },
    },
    (a) => wrap(() => h.saveScenario(db, a)),
  );
  server.registerTool(
    'create_simulation',
    {
      title: 'Crear simulación',
      description:
        'Registra una compra o venta imaginaria (inmutable) para medir la idea a 2, 6 y 12 semanas. Úsala solo si el usuario lo pide.',
      inputSchema: {
        ...cardRef,
        side: z.enum(['buy', 'sell']),
        finish: z.enum(['nonfoil', 'foil', 'etched']).default('nonfoil'),
        quantity: z.number().int().min(1).default(1),
        priceEur: z.number().positive(),
        platformId: z.string().default('cardmarket'),
        strategy: z.string().optional(),
        reason: z.string(),
      },
    },
    (a) => wrap(() => h.createSimulation(db, a)),
  );
  server.registerTool(
    'save_prediction',
    {
      title: 'Guardar predicción',
      description:
        'Guarda una predicción para medir su acierto al vencer (sube, baja o estable más/menos del umbral).',
      inputSchema: {
        ...cardRef,
        horizonWeeks: z.union([z.literal(2), z.literal(6), z.literal(12), z.literal(26)]),
        direction: z.enum(['up', 'down', 'flat']),
        thresholdPct: z.number().min(1).max(100).default(10),
        reliability,
        reason: z.string(),
        probability: z.number().min(0).max(1).optional(),
      },
    },
    (a) => wrap(() => h.savePrediction(db, a)),
  );
  server.registerTool(
    'save_summary_analysis',
    {
      title: 'Guardar análisis de resumen',
      description:
        'Guarda el análisis redactado de un resumen (get_summaries) y sus recomendaciones, que se registran como predicciones. Las cifras del texto deben salir de los datos del resumen.',
      inputSchema: {
        summaryId: z.number().int(),
        text: z.string(),
        recommendations: z.array(
          z.object({
            ...cardRef,
            action: z.enum(['comprar', 'vender', 'mantener']),
            reason: z.string(),
            horizonWeeks: z.union([z.literal(2), z.literal(6), z.literal(12), z.literal(26)]),
            risks: z.array(z.string()),
            reliability,
          }),
        ),
      },
    },
    (a) => wrap(() => h.saveSummaryAnalysis(db, a)),
  );
  return server;
}
