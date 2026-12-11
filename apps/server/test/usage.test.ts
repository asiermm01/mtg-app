import { mkdtempSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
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
import {
  archetypeTrends,
  importArchetypeShares,
  importCardUsage,
  recordEdhrecRanks,
  risingCommanderCards,
  UsageImportError,
} from '../src/usage/service.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mtg-use-'));
  db = openDatabase(join(dir, 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
});

describe('rango EDHREC desde los datos de Scryfall', () => {
  it('el importador guarda el mejor rango de cada carta', async () => {
    const cards = JSON.parse(await readFile(FIXTURE, 'utf8')) as Array<Record<string, unknown>>;
    for (const c of cards)
      if (c.name === 'Lightning Bolt') c.edhrec_rank = c.set === '2xm' ? 40 : 55;
    const file = join(dir, 'with-ranks.json');
    writeFileSync(file, JSON.stringify(cards));
    await importScryfallFile(db, file);
    const bolt = getCardBySetNumber(db, '2xm', '117');
    const rows = db
      .prepare('SELECT metric, value FROM usage_series WHERE oracle_id = ?')
      .all(bolt?.oracleId);
    expect(rows).toEqual([{ metric: 'edhrec_rank', value: 40 }]);
  });

  it('detecta las cartas que más suben en popularidad', () => {
    const bolt = getCardBySetNumber(db, '2xm', '117')?.oracleId ?? '';
    const etali = getCardBySetNumber(db, 'mom', '137')?.oracleId ?? '';
    recordEdhrecRanks(
      db,
      new Map([
        [bolt, 100],
        [etali, 900],
      ]),
      '2026-11-01',
    );
    recordEdhrecRanks(
      db,
      new Map([
        [bolt, 80],
        [etali, 300],
      ]),
      '2026-12-05',
    );
    const r = risingCommanderCards(db, { days: 30, maxRank: 5000, limit: 10 });
    expect(r.baseDate).toBe('2026-11-01');
    expect(r.cards.map((c) => [c.name.split(',')[0], c.gained])).toEqual([
      ['Etali', 600],
      ['Lightning Bolt', 20],
    ]);
    expect(risingCommanderCards(db, { days: 30, maxRank: 100, limit: 10 }).cards).toHaveLength(1);
    expect(risingCommanderCards(db, { days: 180, maxRank: 5000, limit: 10 }).baseDate).toBeNull();
  });
});

describe('importación manual', () => {
  it('cuotas de arquetipos en % o fracción, con errores por línea y tendencia', () => {
    const r1 = importArchetypeShares(
      db,
      'Arquetipo,Cuota\nBoros Energy,12,5%\nAmulet Titan;0.08\nmal',
      {
        format: 'Modern',
        date: '2026-11-01',
      },
    );
    expect(r1.imported).toBe(2);
    expect(r1.errors).toHaveLength(1);
    expect(
      db.prepare("SELECT share FROM archetype_series WHERE archetype = 'Boros Energy'").get(),
    ).toEqual({ share: 0.125 });
    importArchetypeShares(db, 'Boros Energy\t15%\nAmulet Titan\t0,08', {
      format: 'modern',
      date: '2026-11-01',
    });
    importArchetypeShares(db, 'Boros Energy,18%', { format: 'modern', date: '2026-12-01' });
    const t = archetypeTrends(db, 'modern');
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ archetype: 'Boros Energy', previousDate: '2026-11-01' });
    expect(t[0]?.change).toBeCloseTo(0.03);
    expect(() =>
      importArchetypeShares(db, 'x,1', { format: 'modern', date: '01/12/2026' }),
    ).toThrow(UsageImportError);
  });

  it('uso de cartas por nombre', () => {
    const r = importCardUsage(db, 'Carta,Mazos\nLightning Bolt,1200\nNo Existe,3', {
      format: 'modern',
      date: '2026-12-01',
    });
    expect(r).toEqual({ imported: 1, errors: ['Línea 3: «No Existe,3» no se ha reconocido.'] });
  });

  it('API', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const imp = await app.inject({
      method: 'POST',
      url: '/api/usage/import',
      payload: {
        kind: 'archetypes',
        text: 'Boros Energy,20%',
        format: 'modern',
        date: '2026-12-01',
      },
    });
    expect(imp.json()).toMatchObject({ imported: 1 });
    expect(
      ((await app.inject({ url: '/api/usage/archetypes' })).json() as { archetypes: unknown[] })
        .archetypes,
    ).toHaveLength(1);
    expect((await app.inject({ url: '/api/usage/rising' })).json()).toMatchObject({ cards: [] });
    const bad = await app.inject({
      method: 'POST',
      url: '/api/usage/import',
      payload: { text: 'x', format: 'm', date: 'x' },
    });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
});
