import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/connection.js';
import {
  addNote,
  dashboard,
  evaluateDueTrades,
  listTrades,
  recordTrade,
  SimulationError,
  type TradeInput,
} from '../simulations/service.js';

export async function simulationRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;

  // Al abrir la sección se evalúan los horizontes vencidos (cálculo local, sin descargas).
  app.get('/api/simulations', async () => {
    const evaluatedNow = evaluateDueTrades(db);
    const trades = listTrades(db);
    return { trades, dashboard: dashboard(trades), evaluatedNow };
  });

  app.post<{ Body: TradeInput }>('/api/simulations', async (req, reply) => {
    try {
      return reply.code(201).send({ id: recordTrade(db, req.body) });
    } catch (err) {
      if (err instanceof SimulationError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });

  app.post<{ Params: { id: string }; Body: { text?: string } }>(
    '/api/simulations/:id/notes',
    async (req, reply) => {
      try {
        addNote(db, Number(req.params.id), req.body?.text ?? '');
        return reply.code(201).send({ ok: true });
      } catch (err) {
        if (err instanceof SimulationError) return reply.code(400).send({ error: err.message });
        throw err;
      }
    },
  );
}
