import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/connection.js';
import {
  type Assumptions,
  availableBoosters,
  boxReport,
  DEFAULT_PACKS,
  defaultAssumptions,
  downloadBoosterConfig,
  listBoxes,
  listEstimates,
  ranking,
  resolveDueEstimates,
  SealedError,
  saveEstimate,
  upsertBox,
} from '../sealed/service.js';

// Ficción › Cajas de sobres (APP-22). La descarga de MTGJSON solo ocurre al pulsar el botón (D9).

function assumptionsFrom(q: Record<string, unknown>): Partial<Assumptions> {
  const out: Partial<Assumptions> = {};
  const int = (v: unknown) => (v === undefined || v === '' ? undefined : Number(v));
  const min = int(q.minSaleCents);
  const bulk = int(q.bulkCardCents);
  const disc = int(q.listDiscountBp);
  const boxes = int(q.boxes);
  if (min !== undefined && Number.isInteger(min) && min >= 0) out.minSaleCents = min;
  if (bulk !== undefined && Number.isInteger(bulk) && bulk >= 0 && bulk <= 1000)
    out.bulkCardCents = bulk;
  if (disc !== undefined && Number.isInteger(disc) && disc >= 0 && disc <= 5000)
    out.listDiscountBp = disc;
  if (boxes !== undefined && Number.isInteger(boxes) && boxes >= 100 && boxes <= 50_000)
    out.boxes = boxes;
  if (typeof q.platformId === 'string' && q.platformId) out.platformId = q.platformId;
  return out;
}

async function guard(reply: FastifyReply, fn: () => unknown) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SealedError) return reply.code(400).send({ error: err.message });
    throw err;
  }
}

export async function sealedRoutes(
  app: FastifyInstance,
  opts: { db: Db; config: AppConfig; fetchImpl?: typeof fetch },
): Promise<void> {
  const { db } = opts;

  app.get('/api/sealed', async () => {
    const resolvedNow = resolveDueEstimates(db);
    return {
      boxes: listBoxes(db),
      boosters: availableBoosters(db),
      estimates: listEstimates(db),
      assumptions: defaultAssumptions(db),
      defaultPacks: DEFAULT_PACKS,
      resolvedNow,
    };
  });

  app.post<{ Body: { setCode?: string } }>('/api/sealed/boosters', async (req, reply) =>
    guard(reply, () =>
      downloadBoosterConfig(db, {
        dataDir: opts.config.dataDir,
        setCode: req.body?.setCode ?? '',
        fetchImpl: opts.fetchImpl,
      }),
    ),
  );

  app.post<{
    Body: {
      setCode: string;
      boosterName: string;
      name?: string;
      packsPerBox?: number;
      priceCents?: number;
      priceSource?: string;
    };
  }>('/api/sealed/boxes', async (req, reply) =>
    guard(reply, () => reply.code(201).send({ id: upsertBox(db, req.body ?? ({} as never)) })),
  );

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>(
    '/api/sealed/boxes/:id',
    async (req, reply) =>
      guard(reply, () => boxReport(db, Number(req.params.id), assumptionsFrom(req.query))),
  );

  app.get<{ Querystring: Record<string, string> }>('/api/sealed/ranking', async (req, reply) =>
    guard(reply, () =>
      ranking(
        db,
        {
          boosterName: req.query.boosterName || undefined,
          year: req.query.year ? Number(req.query.year) : undefined,
        },
        assumptionsFrom(req.query),
      ),
    ),
  );

  app.post<{ Params: { id: string }; Body: { horizonWeeks?: number } & Record<string, unknown> }>(
    '/api/sealed/boxes/:id/estimates',
    async (req, reply) =>
      guard(reply, () =>
        reply.code(201).send({
          id: saveEstimate(
            db,
            Number(req.params.id),
            (req.body?.horizonWeeks ?? 12) as 2 | 6 | 12 | 26,
            assumptionsFrom(req.body ?? {}),
          ),
        }),
      ),
  );
}
