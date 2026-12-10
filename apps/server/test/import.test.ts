import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { addItem, listCollection } from '../src/collection/service.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import { commitManabox, previewManabox } from '../src/import/manabox.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let csv: string;

beforeEach(async () => {
  db = openDatabase(join(mkdtempSync(join(tmpdir(), 'mtg-imp-')), 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  const bolt = getCardBySetNumber(db, '2xm', '117');
  csv = [
    '﻿Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Condition,Language,Purchase price currency',
    `Lightning Bolt,2XM,Double Masters,117,normal,uncommon,3,1,${bolt?.id},"1,20",false,false,near_mint,en,EUR`,
    'Lightning Bolt,2XM,Double Masters,117,foil,uncommon,1,2,,4.5,false,false,light_played,en,USD',
    'Carta Rara,XXX,Inventada,1,normal,rare,1,3,00000000-0000-0000-0000-000000000000,,false,false,near_mint,en,EUR',
    'Lightning Bolt,2XM,Double Masters,117,etched,uncommon,1,4,,,false,false,near_mint,en,EUR',
  ].join('\r\n');
});

describe('importación de ManaBox', () => {
  it('identifica filas por Scryfall ID o por set y número, y marca las que fallan', () => {
    const p = previewManabox(db, csv);
    expect(p.matched).toBe(2);
    expect(p.unmatched).toBe(2);
    expect(p.cards).toBe(4);
    const [first, second, third, fourth] = p.rows;
    expect([first?.quantity, first?.condition, first?.purchasePriceCents]).toEqual([3, 'NM', 120]);
    expect([second?.finish, second?.condition, second?.purchasePriceCents]).toEqual([
      'foil',
      'LP',
      null,
    ]);
    expect(third?.problem).toMatch(/no encontrada/);
    expect(fourth?.problem).toMatch(/etched/);
  });

  it('rechaza un CSV que no es de ManaBox', () => {
    expect(() => previewManabox(db, 'a,b\n1,2')).toThrow(/ManaBox/);
  });

  it('añade o reemplaza sin tocar lo añadido a mano', () => {
    const bolt = getCardBySetNumber(db, '2xm', '117');
    addItem(db, { cardId: bolt?.id ?? '', quantity: 1, finish: 'nonfoil' });
    commitManabox(db, csv, { filename: 'a.csv', mode: 'add' });
    commitManabox(db, csv, { filename: 'a.csv', mode: 'add' });
    expect(listCollection(db).length).toBe(5);
    const r = commitManabox(db, csv, { filename: 'a.csv', mode: 'replace' });
    expect(r.imported).toBe(2);
    expect(listCollection(db).length).toBe(3);
  });

  it('API: vista previa y confirmación', async () => {
    const app = await buildApp({ db, config: { ...loadConfig({}), anthropicApiKey: undefined } });
    const preview = await app.inject({
      method: 'POST',
      url: '/api/import/manabox/preview',
      payload: { csv },
    });
    expect(preview.json()).toMatchObject({ matched: 2, unmatched: 2 });
    const commit = await app.inject({
      method: 'POST',
      url: '/api/import/manabox/commit',
      payload: { csv, filename: 'x.csv' },
    });
    expect(commit.json()).toMatchObject({ imported: 2, skipped: 2 });
    const bad = await app.inject({
      method: 'POST',
      url: '/api/import/manabox/preview',
      payload: { csv: '' },
    });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
});
