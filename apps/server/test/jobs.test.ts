import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import {
  backupsToDelete,
  createBackup,
  restoreBackup,
  rotateBackups,
  verifyBackup,
} from '../src/jobs/backup.js';
import {
  isDue,
  JOBS,
  jobStatus,
  recoverInterrupted,
  runDueJobs,
  runJob,
} from '../src/jobs/scheduler.js';

let db: Db;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mtg-job-'));
  db = openDatabase(join(dir, 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
});

describe('rotación de copias', () => {
  it('conserva 7 diarias y 4 semanales', () => {
    const files = Array.from({ length: 60 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 9, 1) + i * 86_400_000).toISOString().slice(0, 10);
      return `mtg-${d}.db`;
    });
    const remove = backupsToDelete(files);
    const kept = files.filter((f) => !remove.includes(f)).sort();
    expect(kept).toHaveLength(11);
    expect(kept.slice(-7)[0]).toBe('mtg-2026-11-23.db');
    expect(backupsToDelete(['mtg-2026-12-01.db', 'otro.txt'])).toEqual([]);
  });
});

describe('copias y restauración', () => {
  it('crea una copia verificable y la restaura en una base nueva con los mismos datos', async () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('prueba', '\"42\"')").run();
    const file = await createBackup(db, dir, new Date('2026-12-11T03:00:00Z'));
    expect(file.endsWith('mtg-2026-12-11.db')).toBe(true);
    const v = verifyBackup(file);
    expect(v.ok).toBe(true);
    expect(v.tables).toBeGreaterThan(30);

    const target = join(dir, 'restaurada.db');
    writeFileSync(target, 'basura');
    const { previous } = restoreBackup(file, target);
    expect(previous).toBe(`${target}.antes-de-restaurar`);
    const restored = openDatabase(target);
    expect(restored.prepare("SELECT value FROM settings WHERE key = 'prueba'").get()).toEqual({
      value: '"42"',
    });
    restored.close();

    const bad = join(dir, 'mala.db');
    writeFileSync(bad, 'no es sqlite');
    expect(() => restoreBackup(bad, target)).toThrow();
  });

  it('la rotación borra del disco las sobrantes', async () => {
    for (let i = 0; i < 10; i++) await createBackup(db, dir, new Date(Date.UTC(2026, 11, 1 + i)));
    const removed = rotateBackups(dir);
    expect(removed.length).toBe(2);
    expect(readdirSync(join(dir, 'backups'))).toHaveLength(8);
  });
});

describe('planificador', () => {
  it('ejecuta lo que toca, recupera lo perdido y no repite antes de tiempo', async () => {
    const t0 = new Date('2026-12-11T08:00:00Z');
    expect((await runDueJobs(db, dir, t0)).sort()).toEqual([
      'alerts',
      'backup',
      'evaluate',
      'summaries',
    ]);
    expect(await runDueJobs(db, dir, new Date('2026-12-11T09:00:00Z'))).toEqual([]);
    // Siete horas después solo toca el de alertas (cada 6 h).
    expect(await runDueJobs(db, dir, new Date('2026-12-11T15:00:00Z'))).toEqual(['alerts']);
    // Tras tres días apagado, al arrancar se recuperan todos una sola vez.
    expect((await runDueJobs(db, dir, new Date('2026-12-14T10:00:00Z'))).sort()).toEqual([
      'alerts',
      'backup',
      'evaluate',
      'summaries',
    ]);
    const status = jobStatus(db);
    expect(status.every((s) => s.last?.status === 'ok')).toBe(true);
    expect(status.find((s) => s.id === 'backup')?.last?.message).toMatch(
      /mtg-2026-12-14\.db creada/,
    );
  });

  it('un trabajo no se ejecuta dos veces en paralelo y los errores quedan registrados', async () => {
    let release: () => void = () => {};
    const slow = {
      id: 'lento',
      label: 'Lento',
      everyHours: 1,
      run: () =>
        new Promise<string>((r) => {
          release = () => r('hecho');
        }),
    };
    const first = runJob(db, dir, slow);
    expect(await runJob(db, dir, slow)).toBe(false);
    release();
    expect(await first).toBe(true);
    const failing = {
      id: 'falla',
      label: 'Falla',
      everyHours: 1,
      run: () => {
        throw new Error('boom');
      },
    };
    await runJob(db, dir, failing);
    expect(
      db.prepare("SELECT status, detail FROM job_runs WHERE job = 'falla'").get(),
    ).toMatchObject({ status: 'error' });
    expect(isDue(db, failing, new Date())).toBe(false);
  });

  it('marca como error lo que quedó a medias al cerrarse', () => {
    db.prepare(
      "INSERT INTO job_runs (job, started_at, status) VALUES ('backup', '2026-12-01T00:00:00Z', 'running')",
    ).run();
    expect(recoverInterrupted(db)).toBe(1);
    expect(JOBS.every((j) => !j.id.includes('sync'))).toBe(true);
  });

  it('API', async () => {
    const app = await buildApp({
      db,
      config: { ...loadConfig({}), dataDir: dir, anthropicApiKey: undefined },
    });
    expect((await app.inject({ method: 'POST', url: '/api/jobs/backup/run' })).statusCode).toBe(
      200,
    );
    const r = (await app.inject({ url: '/api/jobs' })).json() as {
      jobs: unknown[];
      backups: unknown[];
    };
    expect(r.jobs).toHaveLength(4);
    expect(r.backups).toHaveLength(1);
    expect((await app.inject({ method: 'POST', url: '/api/jobs/nada/run' })).statusCode).toBe(404);
    await app.close();
  });
});
