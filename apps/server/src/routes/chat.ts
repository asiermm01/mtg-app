import type { FastifyInstance, FastifyReply } from 'fastify';
import { BudgetError, getBudget } from '../ai/budget.js';
import {
  deleteThread,
  estimateCents,
  getScenario,
  getThread,
  listScenarios,
  listThreads,
  runScenario,
  scenarioToPredictions,
  sendChatMessage,
} from '../ai/chat.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';

/** Respuesta en streaming con Server-Sent Events: text, tool, done y error. */
function sse(reply: FastifyReply) {
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  return (event: string, data: unknown) =>
    reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function chatRoutes(
  app: FastifyInstance,
  opts: { db: Db; config: AppConfig; fetchImpl?: typeof fetch },
): Promise<void> {
  const { db, config } = opts;
  const budget = () => getBudget(db, Boolean(config.anthropicApiKey));

  app.get('/api/chat/estimate', async () => {
    const b = budget();
    return {
      ...b,
      chatCents: estimateCents(db, b.model, 'chat'),
      scenarioCents: estimateCents(db, b.model, 'scenario'),
    };
  });

  app.get('/api/chat/threads', async () => ({ threads: listThreads(db) }));
  app.get<{ Params: { id: string } }>('/api/chat/threads/:id', async (req) => ({
    messages: getThread(db, Number(req.params.id)),
  }));
  app.delete<{ Params: { id: string }; Querystring: { confirm?: string } }>(
    '/api/chat/threads/:id',
    async (req, reply) => {
      if (req.query.confirm !== 'true')
        return reply.code(400).send({ error: 'Falta confirmar (confirm=true).' });
      return deleteThread(db, Number(req.params.id))
        ? { ok: true }
        : reply.code(404).send({ error: 'Conversación no encontrada.' });
    },
  );

  // Solo por orden directa: el cliente confirma tras ver el coste estimado.
  app.post<{ Body: { threadId?: number; text?: string; confirm?: boolean } }>(
    '/api/chat/messages',
    async (req, reply) => {
      if (req.body?.confirm !== true)
        return reply.code(400).send({ error: 'Confirma el coste estimado.' });
      let b: ReturnType<typeof budget>;
      try {
        b = budget();
        if (!b.configured)
          throw new BudgetError('Falta ANTHROPIC_API_KEY en el archivo .env del servidor.');
        if (b.spentCents + estimateCents(db, b.model, 'chat') > b.limitCents)
          throw new BudgetError('Límite mensual de IA alcanzado.');
      } catch (err) {
        return reply.code(402).send({ error: (err as Error).message });
      }
      const send = sse(reply);
      try {
        const r = await sendChatMessage(db, {
          threadId: req.body?.threadId,
          text: req.body?.text ?? '',
          apiKey: config.anthropicApiKey,
          budget: b,
          fetchImpl: opts.fetchImpl,
          events: {
            onText: (t) => send('text', t),
            onTool: (name, input) => send('tool', { name, input }),
          },
        });
        send('done', r);
      } catch (err) {
        send('error', { error: (err as Error).message });
      }
      reply.raw.end();
    },
  );

  app.get('/api/scenarios', async () => ({ scenarios: listScenarios(db) }));
  app.get<{ Params: { id: string } }>('/api/scenarios/:id', async (req, reply) => {
    const s = getScenario(db, Number(req.params.id));
    return s ? { scenario: s } : reply.code(404).send({ error: 'Escenario no encontrado.' });
  });

  app.post<{ Body: { text?: string; confirm?: boolean } }>('/api/scenarios', async (req, reply) => {
    if (req.body?.confirm !== true)
      return reply.code(400).send({ error: 'Confirma el coste estimado.' });
    const b = budget();
    if (!b.configured)
      return reply
        .code(402)
        .send({ error: 'Falta ANTHROPIC_API_KEY en el archivo .env del servidor.' });
    if (b.spentCents + estimateCents(db, b.model, 'scenario') > b.limitCents)
      return reply.code(402).send({ error: 'Límite mensual de IA alcanzado.' });
    const send = sse(reply);
    try {
      const s = await runScenario(db, {
        text: req.body?.text ?? '',
        apiKey: config.anthropicApiKey,
        budget: b,
        fetchImpl: opts.fetchImpl,
        events: {
          onText: (t) => send('text', t),
          onTool: (name, input) => send('tool', { name, input }),
        },
      });
      send('done', { scenario: s });
    } catch (err) {
      send('error', { error: (err as Error).message });
    }
    reply.raw.end();
  });

  app.post<{ Params: { id: string }; Body: { horizonWeeks?: number } }>(
    '/api/scenarios/:id/predictions',
    async (req, reply) => {
      try {
        return {
          created: scenarioToPredictions(
            db,
            Number(req.params.id),
            Number(req.body?.horizonWeeks) || 6,
          ),
        };
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );
}
