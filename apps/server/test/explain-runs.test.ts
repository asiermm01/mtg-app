import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  claudeArgs,
  claudeEnv,
  ExplainRunner,
  findClaude,
  friendlyError,
  stepFromEvent,
} from '../src/ai/claudeRunner.js';
import { buildApp } from '../src/app.js';
import { importScryfallFile } from '../src/catalog/importer.js';
import { getCardBySetNumber } from '../src/catalog/search.js';
import { type AppConfig, loadConfig } from '../src/config.js';
import { type Db, openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedSettings } from '../src/db/seed.js';
import { saveExplanation } from '../src/mcp/handlers.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/scryfall-sample.json', import.meta.url));
let db: Db;
let bolt: string;
let config: AppConfig;

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  kill() {
    this.killed = true;
    return true;
  }
  event(e: unknown) {
    this.stdout.write(`${JSON.stringify(e)}\n`);
  }
}
let child: FakeChild;
let spawned: { cmd: string; args: string[]; opts: SpawnOptions }[];

const tick = () => new Promise((r) => setTimeout(r, 10));
const tool = (name: string) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name }] },
});

function runner(claudePath: string | null = 'claude.exe') {
  return new ExplainRunner(db, config, {
    claudePath,
    spawnImpl: (cmd, args, opts) => {
      child = new FakeChild();
      spawned.push({ cmd, args, opts });
      return child as unknown as ChildProcess;
    },
  });
}

const req = () => ({
  cardId: bolt,
  finish: 'foil' as const,
  windowDays: 7,
  changeBasisPoints: 130920,
});

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mtg-run-'));
  db = openDatabase(join(dir, 'mtg.db'));
  runMigrations(db);
  seedSettings(db);
  await importScryfallFile(db, FIXTURE);
  bolt = getCardBySetNumber(db, '2xm', '117')?.id ?? '';
  config = { ...loadConfig({}), dataDir: dir, anthropicApiKey: undefined };
  spawned = [];
});

describe('ejecución de Claude Code', () => {
  it('muestra los pasos y termina cuando la explicación queda guardada', async () => {
    const r = runner();
    const run = r.start(req());
    const prompt = String(child.stdin.read());
    expect(prompt).toContain('Lightning Bolt (2XM), acabado foil, ha variado +1309,2 %');
    expect(prompt).toContain('changePct 1309.2');

    child.event(tool('mcp__mtg-app__get_card'));
    await tick();
    expect(run.step).toBe('Consultando tus precios…');
    child.event(tool('WebSearch'));
    await tick();
    expect(run.step).toBe('Buscando noticias…');

    saveExplanation(db, { ...req(), changePct: 1309.2, noClearExplanation: true, hypotheses: [] });
    child.emit('close', 0);
    expect(r.current()).toMatchObject({ status: 'done', error: null });
  });

  it('no da por buena una ejecución que no guardó nada', () => {
    const r = runner();
    r.start(req());
    child.emit('close', 0);
    expect(r.current()?.status).toBe('error');
    expect(r.current()?.error).toMatch(/sin guardar/);
  });

  it('explica el fallo por límite de uso', async () => {
    const r = runner();
    r.start(req());
    child.event({ type: 'result', is_error: true, result: "You've hit your session limit" });
    await tick();
    child.emit('close', 1);
    expect(r.current()?.error).toMatch(/límite de uso de tu plan/);
  });

  it('repetir la misma carta no gasta otra consulta; otra carta espera', () => {
    const r = runner();
    const first = r.start(req());
    expect(r.start(req())).toBe(first);
    expect(spawned).toHaveLength(1);
    expect(() => r.start({ ...req(), finish: 'nonfoil' })).toThrow(/otra carta/);
  });

  it('cancelar detiene el proceso y permite volver a empezar', () => {
    const r = runner();
    r.start(req());
    const old = child;
    expect(r.cancel()?.status).toBe('cancelled');
    expect(old.killed).toBe(true);
    const next = r.start(req());
    old.emit('close', 1);
    expect(next.status).toBe('running');
  });

  it('solo permite lo imprescindible y nunca usa la API de pago', () => {
    const args = claudeArgs('C:/datos');
    const argOf = (flag: string) => args[args.indexOf(flag) + 1];
    expect(args).toEqual(expect.arrayContaining(['--restricted', '--strict-mcp-config']));
    expect(argOf('--permission-mode')).toBe('dontAsk');
    expect(argOf('--tools')).toBe('WebSearch');
    expect(argOf('--allowedTools')?.split(',')).toEqual([
      'WebSearch',
      'mcp__mtg-app__get_card',
      'mcp__mtg-app__get_trends',
      'mcp__mtg-app__save_explanation',
    ]);
    expect(JSON.parse(argOf('--mcp-config') ?? '').mcpServers['mtg-app'].env.DATA_DIR).toBe(
      'C:/datos',
    );
    expect(claudeEnv({ PATH: 'x', ANTHROPIC_API_KEY: 'k', CLAUDECODE: '1' })).toEqual({
      PATH: 'x',
    });
  });

  it('interpreta eventos y errores', () => {
    expect(stepFromEvent(tool('mcp__mtg-app__save_explanation'))).toBe('Guardando la explicación…');
    expect(stepFromEvent({ type: 'system' })).toBeNull();
    expect(friendlyError('Please run /login')).toMatch(/inicia sesión/);
    expect(findClaude({ CLAUDE_PATH: 'z:/claude' }, (p) => p === 'z:/claude')).toBe('z:/claude');
    expect(findClaude({}, () => false)).toBeNull();
  });
});

describe('API del botón Explicar', () => {
  it('inicia, consulta y cancela', async () => {
    const app = await buildApp({ db, config, explainRunner: runner() });
    const started = await app.inject({
      method: 'POST',
      url: '/api/explain-runs',
      payload: req(),
    });
    expect(started.statusCode).toBe(202);
    const current = await app.inject({ url: '/api/explain-runs/current' });
    expect(current.json().run).toMatchObject({ cardId: bolt, status: 'running' });
    const cancelled = await app.inject({ method: 'DELETE', url: '/api/explain-runs/current' });
    expect(cancelled.json().run.status).toBe('cancelled');
    await app.close();
  });

  it('rechaza peticiones no válidas y avisa si falta Claude Code', async () => {
    const app = await buildApp({ db, config, explainRunner: runner(null) });
    const post = (payload: object) =>
      app.inject({ method: 'POST', url: '/api/explain-runs', payload });
    expect((await post({})).statusCode).toBe(400);
    expect((await post({ ...req(), windowDays: 0 })).statusCode).toBe(400);
    expect((await post({ ...req(), cardId: 'nada' })).statusCode).toBe(404);
    const missing = await post(req());
    expect(missing.statusCode).toBe(503);
    expect(missing.json().error).toMatch(/Claude Code/);
    await app.close();
  });
});
