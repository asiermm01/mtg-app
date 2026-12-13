import { HealthResponse } from '@mtg/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { type AppConfig, loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';

let db: Db;

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return { ...loadConfig({}), dbPath: ':memory:', anthropicApiKey: undefined, ...overrides };
}

beforeEach(() => {
  db = openDatabase(':memory:');
});

afterEach(() => {
  db.close();
});

describe('migraciones', () => {
  it('crea todas las tablas del esquema', () => {
    runMigrations(db);
    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((row) => row.name);
    for (const table of [
      'cards',
      'price_latest',
      'price_history',
      'collection_items',
      'predictions',
      'job_runs',
      'card_names',
      'card_names_fts',
      'sync_state',
    ]) {
      expect(names).toContain(table);
    }
  });

  it('no vuelve a aplicar migraciones ya aplicadas', () => {
    expect(runMigrations(db).applied).toHaveLength(9);
    expect(runMigrations(db).applied).toHaveLength(0);
  });

  it('activa las claves foráneas', () => {
    runMigrations(db);
    expect(() =>
      db
        .prepare(
          "INSERT INTO collection_items (card_id, quantity, finish, created_at, updated_at) VALUES ('no-existe', 1, 'nonfoil', 'x', 'x')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
  });
});

describe('ajustes por defecto', () => {
  it('respeta las decisiones D3 y D7 y no sobrescribe cambios del usuario', () => {
    runMigrations(db);
    seedSettings(db);
    const get = (key: string) =>
      JSON.parse(
        (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string })
          .value,
      );
    expect(get('aiMonthlyLimitCents')).toBe(200);
    expect(get('aiOnlyOnDirectOrder')).toBe(true);
    expect(get('highlightAbsChangeCents')).toBe(100);

    db.prepare("UPDATE settings SET value = '500' WHERE key = 'aiMonthlyLimitCents'").run();
    seedSettings(db);
    expect(get('aiMonthlyLimitCents')).toBe(500);
  });
});

describe('GET /api/health', () => {
  it('responde con el contrato compartido', async () => {
    runMigrations(db);
    const app = await buildApp({ db, config: testConfig() });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    const body = HealthResponse.parse(res.json());
    expect(body.database).toEqual({ ok: true, migrations: 9 });
    expect(body.aiConfigured).toBe(false);
    await app.close();
  });

  it('nunca devuelve la clave de la API', async () => {
    runMigrations(db);
    const secret = 'sk-ant-secreto-de-prueba';
    const app = await buildApp({ db, config: testConfig({ anthropicApiKey: secret }) });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.json().aiConfigured).toBe(true);
    expect(res.body).not.toContain(secret);
    await app.close();
  });
});

describe('cliente de Drizzle', () => {
  it('consulta los ajustes con los tipos generados', async () => {
    const { createOrm, schema } = await import('../src/db/client.js');
    runMigrations(db);
    seedSettings(db);
    const orm = createOrm(db);
    const rows = orm.select().from(schema.settings).all();
    expect(rows.map((row) => row.key)).toContain('aiMonthlyLimitCents');
  });
});

describe('ajustes', () => {
  it('lee y cambia solo los ajustes permitidos, con validación', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { openDatabase } = await import('../src/db/connection.js');
    const { runMigrations } = await import('../src/db/migrate.js');
    const { seedSettings } = await import('../src/db/seed.js');
    const { buildApp } = await import('../src/app.js');
    const { loadConfig } = await import('../src/config.js');
    const { getBudget } = await import('../src/ai/budget.js');
    const db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-set-')), 'mtg.db'));
    runMigrations(db);
    seedSettings(db);
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    expect((await app.inject({ url: '/api/settings' })).json()).toMatchObject({
      settings: { aiMonthlyLimitCents: 200, aiMode: 'claude' },
    });
    const patch = async (payload: Record<string, unknown>) =>
      (await app.inject({ method: 'PATCH', url: '/api/settings', payload })).statusCode;
    expect(await patch({ aiMode: 'api' })).toBe(200);
    expect(await patch({ aiMode: 'gpt' })).toBe(400);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: '/api/settings',
          payload: { aiMonthlyLimitCents: 500 },
        })
      ).statusCode,
    ).toBe(200);
    expect(getBudget(db, true).limitCents).toBe(500);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: '/api/settings',
          payload: { aiMonthlyLimitCents: -1 },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: '/api/settings',
          payload: { aiOnlyOnDirectOrder: false },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: '/api/settings',
          payload: { aiDefaultModel: 'gpt' },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
  });
});
