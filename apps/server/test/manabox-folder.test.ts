import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { addItem } from '../src/collection/service.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import {
  diffManabox,
  expandFolder,
  findLatestCsv,
  folderStatus,
  importLatest,
} from '../src/import/folder.js';
import { commitManabox } from '../src/import/manabox.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
const HEAD =
  '﻿Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Condition,Language,Purchase price currency';
let db: Db;
let folder: string;
let bolt: string;
let helix: string;

const row = (id: string, qty: number, foil = 'normal', cond = 'near_mint') =>
  `X,,,,${foil},common,${qty},1,${id},,false,false,${cond},en,EUR`;
const csv = (...rows: string[]) => [HEAD, ...rows].join('\r\n');

function write(name: string, content: string, when: Date) {
  const p = join(folder, name);
  writeFileSync(p, content);
  utimesSync(p, when, when);
}

beforeEach(async () => {
  const base = mkdtempSync(join(tmpdir(), 'mtg-mbx-'));
  db = openDatabase(join(base, 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
  helix = getCardBySetNumber(db, 'rav', '213')?.id ?? '';
  folder = join(base, 'ManaBox');
  mkdirSync(folder);
});

describe('carpeta de ManaBox', () => {
  it('elige el CSV más reciente e ignora otros archivos', () => {
    expect(findLatestCsv(folder)).toBeNull();
    write('viejo.csv', csv(), new Date('2026-12-01T10:00:00Z'));
    write('nuevo.CSV', csv(), new Date('2026-12-12T10:00:00Z'));
    write('nota.txt', 'x', new Date('2026-12-13T10:00:00Z'));
    mkdirSync(join(folder, 'sub.csv'));
    expect(findLatestCsv(folder)?.name).toBe('nuevo.CSV');
    expect(() => findLatestCsv(join(folder, 'no-existe'))).toThrow(/no existe/);
    expect(expandFolder('~/x')).not.toContain('~');
  });

  it('calcula altas, cambios y bajas solo sobre lo importado de ManaBox', () => {
    commitManabox(db, csv(row(bolt, 2), row(helix, 1)), { filename: 'a.csv', mode: 'add' });
    addItem(db, { cardId: helix, quantity: 5, finish: 'nonfoil' }); // a mano: no cuenta
    const d = diffManabox(
      db,
      csv(row(bolt, 3), row(bolt, 1, 'foil'), row('00000000-0000-0000-0000-000000000000', 1)),
    );
    expect(d.added.map((e) => [e.name, e.finish, e.before, e.after])).toEqual([
      ['Lightning Bolt', 'foil', 0, 1],
    ]);
    expect(d.changed.map((e) => [e.name, e.before, e.after])).toEqual([['Lightning Bolt', 2, 3]]);
    expect(d.removed.map((e) => [e.name, e.before, e.after])).toEqual([['Lightning Helix', 1, 0]]);
    expect([d.unitsBefore, d.unitsAfter, d.manualUnits, d.skipped.length]).toEqual([3, 4, 5, 1]);
  });

  it('avisa si el CSV es anterior a la última importación e importa en modo reemplazo', () => {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('manaboxFolder', ?)").run(
      JSON.stringify(folder),
    );
    write('export.csv', csv(row(bolt, 2)), new Date('2020-01-01T00:00:00Z'));
    addItem(db, { cardId: helix, quantity: 1, finish: 'nonfoil' });
    commitManabox(db, csv(row(helix, 4)), { filename: 'previo.csv', mode: 'add' });
    const s = folderStatus(db);
    expect(s).toMatchObject({
      exists: true,
      olderThanLastImport: true,
      latest: { name: 'export.csv' },
    });
    expect(s.diff?.removed).toHaveLength(1);

    expect(() => importLatest(db, { expectedName: 'export.csv', confirm: false })).toThrow(
      /Confirma/,
    );
    expect(() => importLatest(db, { expectedName: 'otro.csv', confirm: true })).toThrow(
      /ha cambiado/,
    );
    importLatest(db, { expectedName: 'export.csv', confirm: true });
    const rows = db
      .prepare('SELECT card_id, quantity, source FROM collection_items ORDER BY source')
      .all();
    expect(rows).toEqual([
      { card_id: bolt, quantity: 2, source: 'csv:manabox' },
      { card_id: helix, quantity: 1, source: 'manual' },
    ]);
    expect(folderStatus(db)).toMatchObject({ alreadyImported: true, olderThanLastImport: false });
  });

  it('rutas: ajuste validado, MANABOX_DIR como respaldo y estado de la carpeta', async () => {
    write('export.csv', csv(row(bolt, 1)), new Date());
    const app = await buildApp({
      db,
      config: { ...loadConfig({}), anthropicApiKey: undefined, manaboxDir: folder },
    });
    const status = (await app.inject({ url: '/api/import/manabox/folder' })).json();
    expect(status).toMatchObject({ folder, exists: true, latest: { name: 'export.csv' } });
    expect(status.diff.added).toHaveLength(1);
    const bad = await app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: { manaboxFolder: join(folder, 'nada') },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/no existe/);
    const ok = await app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: { manaboxFolder: folder },
    });
    expect(ok.statusCode).toBe(200);
    const imp = await app.inject({
      method: 'POST',
      url: '/api/import/manabox/folder/import',
      payload: { fileName: 'export.csv', confirm: true },
    });
    expect(imp.statusCode).toBe(200);
    expect(imp.json()).toMatchObject({ imported: 1 });
    await app.close();
  });
});
