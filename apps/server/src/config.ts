import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';

// Raíz del repositorio: apps/server/src (o dist) -> ../../..
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const envPath = resolve(repoRoot, '.env');
if (existsSync(envPath)) {
  loadEnv({ path: envPath, quiet: true });
}

export interface AppConfig {
  port: number;
  dataDir: string;
  dbPath: string;
  /** La clave se queda en el servidor; solo se expone si existe o no. */
  anthropicApiKey: string | undefined;
  /** APP-20: carpeta sincronizada donde exporto el CSV de ManaBox (opcional; también editable en ajustes). */
  manaboxDir?: string;
  /** Web compilada (apps/web/dist): si existe, el servidor la sirve y la app funciona con un solo proceso. */
  webDistDir?: string;
  /** Si se indica, el servidor se apaga solo tras estos minutos sin peticiones (modo lanzador de Windows). */
  idleExitMinutes?: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dataDir = resolve(repoRoot, env.DATA_DIR ?? './data');
  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`PORT no válido: ${env.PORT}`);
  }
  return {
    port,
    dataDir,
    dbPath: resolve(dataDir, 'mtg.db'),
    anthropicApiKey: env.ANTHROPIC_API_KEY?.trim() || undefined,
    manaboxDir: env.MANABOX_DIR?.trim() || undefined,
    webDistDir: resolve(repoRoot, 'apps/web/dist'),
    idleExitMinutes: env.MTG_IDLE_EXIT_MINUTES
      ? Number(env.MTG_IDLE_EXIT_MINUTES) || undefined
      : undefined,
  };
}
