import type { FastifyInstance } from 'fastify';
import { MODEL_PRICING } from '../ai/budget.js';
import type { Db } from '../db/connection.js';
import { isFolder } from '../import/folder.js';

// Ajustes editables desde la app. Solo una lista cerrada de claves con validación.
const EDITABLE: Record<string, (v: unknown) => boolean> = {
  aiMonthlyLimitCents: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000,
  aiMode: (v) => v === 'claude' || v === 'api',
  aiDefaultModel: (v) => typeof v === 'string' && v in MODEL_PRICING,
  highlightAbsChangeCents: (v) => Number.isInteger(v) && (v as number) >= 0,
  sellStrongMinCents: (v) => Number.isInteger(v) && (v as number) >= 50 && (v as number) <= 100_000,
  sellListDiscountBp: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 5000,
  sellBulkLotPctBp: (v) => Number.isInteger(v) && (v as number) >= 500 && (v as number) <= 10_000,
  sellBulkLotSize: (v) => Number.isInteger(v) && (v as number) >= 5 && (v as number) <= 500,
  manaboxFolder: (v) =>
    typeof v === 'string' && v.length <= 1000 && (v.trim() === '' || isFolder(v)),
  sealedMinSaleCents: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000,
  sealedBulkCardCents: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1000,
  priceMinCents: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000,
};

export async function settingsRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;

  app.get('/api/settings', async () => {
    const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const values = Object.fromEntries(
      rows.filter((r) => r.key in EDITABLE).map((r) => [r.key, JSON.parse(r.value)]),
    );
    return { settings: values, models: Object.keys(MODEL_PRICING) };
  });

  app.patch<{ Body: Record<string, unknown> }>('/api/settings', async (req, reply) => {
    const body = req.body ?? {};
    for (const [k, v] of Object.entries(body)) {
      const check = EDITABLE[k];
      if (!check) return reply.code(400).send({ error: `El ajuste ${k} no se puede cambiar.` });
      if (!check(v))
        return reply.code(400).send({
          error:
            k === 'manaboxFolder'
              ? 'Esa carpeta no existe en este ordenador.'
              : `Valor no válido para ${k}.`,
        });
    }
    const upsert = db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    db.transaction(() => {
      for (const [k, v] of Object.entries(body)) upsert.run(k, JSON.stringify(v));
    })();
    return { ok: true };
  });
}
