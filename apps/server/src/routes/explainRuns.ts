import type { FastifyInstance } from 'fastify';
import { ExplainRunner, RunnerError } from '../ai/claudeRunner.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';

// Botón «Explicar» con el plan de Claude (APP-25). La web consulta el estado mientras trabaja.
export async function explainRunRoutes(
  app: FastifyInstance,
  opts: { db: Db; config: AppConfig; runner?: ExplainRunner },
): Promise<void> {
  const runner = opts.runner ?? new ExplainRunner(opts.db, opts.config);
  app.addHook('onClose', async () => {
    runner.cancel();
  });

  app.get('/api/explain-runs/current', async () => ({ run: runner.current() }));

  app.post<{
    Body: {
      cardId?: string;
      finish?: string;
      windowDays?: number;
      changeBasisPoints?: number;
    } | null;
  }>('/api/explain-runs', async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.cardId !== 'string') return reply.code(400).send({ error: 'Falta la carta.' });
    const windowDays = Number(b.windowDays);
    const changeBasisPoints = Number(b.changeBasisPoints);
    if (
      !Number.isInteger(windowDays) ||
      windowDays < 1 ||
      windowDays > 365 ||
      !Number.isFinite(changeBasisPoints)
    )
      return reply.code(400).send({ error: 'La variación no es válida.' });
    try {
      const run = runner.start({
        cardId: b.cardId,
        finish: b.finish === 'foil' || b.finish === 'etched' ? b.finish : 'nonfoil',
        windowDays,
        changeBasisPoints: Math.round(changeBasisPoints),
      });
      return reply.code(202).send({ run });
    } catch (err) {
      if (err instanceof RunnerError)
        return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.delete('/api/explain-runs/current', async () => ({ run: runner.cancel() }));
}
