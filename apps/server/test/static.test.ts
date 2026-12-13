import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';

describe('modo app: el servidor sirve la web compilada', () => {
  it('sirve index.html, archivos y deja la API intacta', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'mtg-dist-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>MTG</title>');
    writeFileSync(join(dist, 'favicon.png'), 'png');
    const db = openDatabase(':memory:');
    runMigrations(db);
    const app = await buildApp({
      db,
      config: { ...loadConfig({}), anthropicApiKey: undefined, webDistDir: dist },
    });
    expect((await app.inject({ url: '/' })).body).toContain('<title>MTG</title>');
    expect((await app.inject({ url: '/realidad/coleccion' })).body).toContain('<title>MTG</title>');
    expect((await app.inject({ url: '/favicon.png' })).body).toBe('png');
    expect((await app.inject({ url: '/api/health' })).json().status).toBe('ok');
    expect((await app.inject({ url: '/api/no-existe' })).statusCode).toBe(404);
    await app.close();
  });

  it('sin web compilada no sirve nada más que la API', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const app = await buildApp({
      db,
      config: {
        ...loadConfig({}),
        anthropicApiKey: undefined,
        webDistDir: join(tmpdir(), 'no-existe'),
      },
    });
    expect((await app.inject({ url: '/' })).statusCode).toBe(404);
    await app.close();
  });
});
