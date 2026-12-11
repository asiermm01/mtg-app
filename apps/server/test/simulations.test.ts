import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import { dayNumber } from '../src/prices/compute.js';
import {
  addNote,
  controlNet,
  dashboard,
  evaluateDueTrades,
  listTrades,
  pickControlCard,
  recordTrade,
  SimulationError,
  tradeNet,
} from '../src/simulations/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt: string;
let etali: string;
const cm = {
  commissionBp: 500,
  commissionCapCents: 10_000,
  fixedFeeCents: 0,
  paymentFeeBp: 0,
  paymentFixedCents: 0,
  shippingCents: 0,
  taxBp: 0,
};

function setPrice(id: string, day: number, c: number) {
  const key = (db.prepare('SELECT key FROM card_keys WHERE card_id = ?').get(id) as { key: number })
    .key;
  db.prepare('INSERT OR REPLACE INTO price_history VALUES (?, 0, ?, ?, NULL)').run(key, day, c);
}

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-sim-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
  etali = getCardBySetNumber(db, 'mom', '137')?.id ?? '';
});

describe('margen neto', () => {
  it('compra: valor de venta neto de comisiones menos lo pagado', () => {
    // Compro 2 a 10 € y a las 6 semanas valen 12 €: vendería por 2 × 11,40 = 22,80 → +2,80 €.
    expect(tradeNet('buy', cm, 1000, 1200, 2)).toBe(280);
    // Si no se mueve, pierdo la comisión.
    expect(tradeNet('buy', cm, 1000, 1000, 1)).toBe(-50);
  });

  it('venta: lo cobrado frente a lo que cobraría ahora', () => {
    expect(tradeNet('sell', cm, 1000, 800, 1)).toBe(190);
    expect(tradeNet('sell', cm, 1000, 1200, 1)).toBe(-190);
  });

  it('control escalado al mismo importe', () => {
    // Control de 5 € que pasa a 6 €: +0,70 € por cada 5 € → 14 % de 20 € = 2,80 €.
    expect(controlNet('buy', cm, 500, 600, 2000)).toBe(280);
  });
});

describe('operaciones simuladas', () => {
  it('elige carta de control del mismo rango, evalúa a 2, 6 y 12 semanas y no se edita', () => {
    const today = dayNumber(new Date().toISOString().slice(0, 10));
    setPrice(bolt, today, 1000);
    setPrice(etali, today, 1100);
    expect(pickControlCard(db, bolt, 1000, () => 0)).toEqual({ cardId: etali, priceCents: 1100 });
    expect(pickControlCard(db, bolt, 5000)).toBeNull();

    const id = recordTrade(db, {
      side: 'buy',
      cardId: bolt,
      finish: 'nonfoil',
      quantity: 2,
      priceCents: 1000,
      platformId: 'cardmarket',
      strategy: 'Reimpresiones',
      reason: 'Bajó por reimpresión',
    });
    expect(() =>
      db.prepare('UPDATE simulated_trades SET price_cents = 1 WHERE id = ?').run(id),
    ).toThrow(/no se modifican/);
    expect(() => db.prepare('DELETE FROM simulated_trades WHERE id = ?').run(id)).toThrow(
      /no se borran/,
    );
    addNote(db, id, 'Sigo pensando que sube');

    setPrice(bolt, today + 14, 1200);
    setPrice(etali, today + 14, 1100);
    const in15days = new Date(Date.now() + 15 * 86_400_000);
    expect(evaluateDueTrades(db, in15days)).toBe(1);
    expect(evaluateDueTrades(db, in15days)).toBe(0);
    const [t] = listTrades(db);
    expect(t?.evaluations).toEqual([
      { horizonWeeks: 2, marketPriceCents: 1200, netResultCents: 280, controlNetResultCents: -100 },
    ]);
    expect(t?.notes.map((n) => n.text)).toEqual(['Sigo pensando que sube']);
    // A las 6 semanas no hay precio guardado: queda pendiente.
    expect(evaluateDueTrades(db, new Date(Date.now() + 43 * 86_400_000))).toBe(0);

    const d = dashboard(listTrades(db));
    expect(d).toMatchObject({
      trades: 1,
      evaluated: 1,
      netCents: 280,
      hitRate: 1,
      beatControlRate: 1,
    });
    expect(d.byStrategy).toEqual([
      { strategy: 'Reimpresiones', trades: 1, netCents: 280, hitRate: 1 },
    ]);
  });

  it('valida los datos de la operación', () => {
    const base = {
      side: 'buy' as const,
      cardId: bolt,
      finish: 'nonfoil' as const,
      quantity: 1,
      priceCents: 100,
      platformId: 'cardmarket',
      reason: 'x',
    };
    expect(() => recordTrade(db, { ...base, reason: ' ' })).toThrow(SimulationError);
    expect(() => recordTrade(db, { ...base, platformId: 'nada' })).toThrow(SimulationError);
    expect(() => recordTrade(db, { ...base, priceCents: 0 })).toThrow(SimulationError);
    expect(recordTrade(db, base)).toBeGreaterThan(0);
  });

  it('API', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/simulations',
      payload: {
        side: 'sell',
        cardId: bolt,
        finish: 'nonfoil',
        quantity: 1,
        priceCents: 500,
        platformId: 'local',
        reason: 'Prueba',
      },
    });
    expect(res.statusCode).toBe(201);
    const list = (await app.inject({ url: '/api/simulations' })).json() as {
      trades: unknown[];
      dashboard: { trades: number };
    };
    expect(list.dashboard.trades).toBe(1);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/simulations/999/notes',
          payload: { text: 'x' },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
  });
});
