import type { Db } from '../db/connection.js';
import { evaluateAlerts } from '../favorites/alerts.js';
import { evaluateDueTrades } from '../simulations/service.js';
import { resolvePredictions } from '../speculation/service.js';
import { ensurePeriodicSummaries } from '../summaries/service.js';
import { createBackup, rotateBackups } from './backup.js';

// Trabajos automáticos del servidor (APP-18). Por las decisiones D3 y D9, ninguno descarga datos ni
// llama a la IA: solo copias de seguridad y cálculos locales. Al arrancar y cada hora se ejecutan los que
// toquen, así que los perdidos con el ordenador apagado se recuperan en cuanto vuelve a arrancar.

export interface JobDef {
  id: string;
  label: string;
  everyHours: number;
  run: (ctx: { db: Db; dataDir: string; now: Date }) => Promise<string> | string;
}

export const JOBS: JobDef[] = [
  {
    id: 'backup',
    label: 'Copia de seguridad',
    everyHours: 24,
    run: async ({ db, dataDir, now }) => {
      const file = await createBackup(db, dataDir, now);
      const removed = rotateBackups(dataDir);
      return `${file.split(/[\\/]/).pop()} creada; ${removed.length} antiguas borradas`;
    },
  },
  {
    id: 'evaluate',
    label: 'Evaluar simulaciones y predicciones vencidas',
    everyHours: 24,
    run: ({ db, now }) =>
      `${evaluateDueTrades(db, now)} evaluaciones, ${resolvePredictions(db, now)} predicciones resueltas`,
  },
  {
    id: 'summaries',
    label: 'Cifras de resúmenes (sin IA)',
    everyHours: 24,
    run: ({ db, now }) => `${ensurePeriodicSummaries(db, now).length} resúmenes nuevos`,
  },
  {
    id: 'alerts',
    label: 'Comprobar alertas de precio',
    everyHours: 6,
    run: ({ db }) => `${evaluateAlerts(db).length} alertas se cumplen`,
  },
];

const running = new Set<string>();

export function isRunning(id: string): boolean {
  return running.has(id);
}

/** Última ejecución correcta o con error de un trabajo. */
function lastRun(db: Db, id: string): { started_at: string; status: string } | undefined {
  return db
    .prepare(
      "SELECT started_at, status FROM job_runs WHERE job = ? AND status <> 'running' ORDER BY id DESC LIMIT 1",
    )
    .get(id) as { started_at: string; status: string } | undefined;
}

export function isDue(db: Db, job: JobDef, now: Date): boolean {
  const last = lastRun(db, job.id);
  if (!last) return true;
  return now.getTime() - new Date(last.started_at).getTime() >= job.everyHours * 3_600_000 - 60_000;
}

/** Ejecuta un trabajo si no está ya en marcha. Devuelve false si se ha saltado por estar en curso. */
export async function runJob(
  db: Db,
  dataDir: string,
  job: JobDef,
  now = new Date(),
): Promise<boolean> {
  if (running.has(job.id)) return false;
  running.add(job.id);
  const started = Date.now();
  const id = Number(
    db
      .prepare("INSERT INTO job_runs (job, started_at, status) VALUES (?, ?, 'running')")
      .run(job.id, now.toISOString()).lastInsertRowid,
  );
  try {
    const detail = await job.run({ db, dataDir, now });
    db.prepare("UPDATE job_runs SET finished_at = ?, status = 'ok', detail = ? WHERE id = ?").run(
      new Date().toISOString(),
      JSON.stringify({ message: detail, ms: Date.now() - started }),
      id,
    );
  } catch (err) {
    db.prepare(
      "UPDATE job_runs SET finished_at = ?, status = 'error', detail = ? WHERE id = ?",
    ).run(
      new Date().toISOString(),
      JSON.stringify({ message: (err as Error).message, ms: Date.now() - started }),
      id,
    );
  } finally {
    running.delete(job.id);
  }
  return true;
}

/** Ejecuta en orden todos los trabajos que toquen. */
export async function runDueJobs(db: Db, dataDir: string, now = new Date()): Promise<string[]> {
  const ran: string[] = [];
  for (const job of JOBS) {
    if (isDue(db, job, now) && (await runJob(db, dataDir, job, now))) ran.push(job.id);
  }
  return ran;
}

/** Marca como error las ejecuciones que quedaron «en curso» porque el servidor se cerró a mitad. */
export function recoverInterrupted(db: Db): number {
  return db
    .prepare(
      "UPDATE job_runs SET status = 'error', finished_at = ?, detail = ? WHERE status = 'running'",
    )
    .run(
      new Date().toISOString(),
      JSON.stringify({ message: 'Interrumpido: el servidor se cerró durante la ejecución' }),
    ).changes;
}

export function startScheduler(
  db: Db,
  dataDir: string,
  log: (msg: string) => void = () => {},
): () => void {
  recoverInterrupted(db);
  const tick = () => {
    runDueJobs(db, dataDir)
      .then((ran) => {
        if (ran.length) log(`Trabajos ejecutados: ${ran.join(', ')}`);
      })
      .catch((err: Error) => log(`Error en el planificador: ${err.message}`));
  };
  // Pequeño retraso para no frenar el arranque.
  const first = setTimeout(tick, 5_000);
  const timer = setInterval(tick, 3_600_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

export function jobStatus(db: Db): Array<{
  id: string;
  label: string;
  everyHours: number;
  running: boolean;
  last: {
    startedAt: string;
    finishedAt: string | null;
    status: string;
    message: string | null;
    ms: number | null;
  } | null;
  lastError: { startedAt: string; message: string | null } | null;
}> {
  return JOBS.map((j) => {
    const r = db
      .prepare(
        'SELECT started_at, finished_at, status, detail FROM job_runs WHERE job = ? ORDER BY id DESC LIMIT 1',
      )
      .get(j.id) as
      | { started_at: string; finished_at: string | null; status: string; detail: string | null }
      | undefined;
    const e = db
      .prepare(
        "SELECT started_at, detail FROM job_runs WHERE job = ? AND status = 'error' ORDER BY id DESC LIMIT 1",
      )
      .get(j.id) as { started_at: string; detail: string | null } | undefined;
    const d = r?.detail ? (JSON.parse(r.detail) as { message?: string; ms?: number }) : null;
    return {
      id: j.id,
      label: j.label,
      everyHours: j.everyHours,
      running: running.has(j.id),
      last: r
        ? {
            startedAt: r.started_at,
            finishedAt: r.finished_at,
            status: r.status,
            message: d?.message ?? null,
            ms: d?.ms ?? null,
          }
        : null,
      lastError: e
        ? {
            startedAt: e.started_at,
            message: e.detail
              ? ((JSON.parse(e.detail) as { message?: string }).message ?? null)
              : null,
          }
        : null,
    };
  });
}
