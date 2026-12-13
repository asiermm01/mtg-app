import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Db } from '../db/connection.js';
import { downloadOrUseCache, fileAgeHours } from '../net/http.js';
import { withBlockHint } from '../net/sources.js';
import { CARDMARKET_GUIDE_URL } from './cardmarket.js';
import { ECB_90D_URL, parseEcbXml, saveFxRates } from './fx.js';
import {
  type BackfillImport,
  backfillHistory,
  type GuideImport,
  importCardmarketGuide,
  importMtgjsonToday,
  type MtgjsonImport,
} from './ingest.js';
import {
  importMtgjsonIdentifiers,
  MTGJSON_ALL_URL,
  MTGJSON_IDENTIFIERS_URL,
  MTGJSON_TODAY_URL,
} from './mtgjson.js';
import { type DayResult, finalizeDay } from './store.js';

const SOURCE = 'prices';
const IDENTIFIERS_MAX_AGE_HOURS = 7 * 24;

export interface PriceSyncReport {
  status: 'done';
  asOfDate?: string;
  fx?: { rates: number; fromCache: boolean };
  identifiers?: { rows: number; mapped: number; fromCache: boolean } | 'reused';
  cardmarket?: (GuideImport & { fromCache: boolean }) | null;
  mtgjson?: (MtgjsonImport & { fromCache: boolean }) | null;
  backfill?: BackfillImport;
  /** Cartas y acabados guardados o descartados por el umbral de precio (D8). */
  day?: DayResult;
  /** Fuentes que fallaron o se usaron desde la copia guardada. */
  warnings: string[];
  ms?: number;
}

let running = false;
let lastError: { at: string; message: string } | null = null;

export function isPriceSyncRunning(): boolean {
  return running;
}

/** Último error de una sincronización lanzada desde la app (se borra al completar otra). */
export function lastPriceSyncError() {
  return lastError;
}

/**
 * Sincroniza precios: tipos de cambio del BCE, correspondencia de MTGJSON, guía de Cardmarket
 * y precios de MTGJSON del día. Después guarda el historial del día (decisiones D1, D2 y D8).
 * Si una fuente falla se sigue con las demás y se usa su última copia guardada si existe.
 * Solo se ejecuta cuando el usuario lo pide (decisión D9): no hay descargas automáticas.
 */
export async function syncPrices(opts: {
  db: Db;
  dataDir: string;
  force?: boolean;
  backfill?: boolean;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}): Promise<PriceSyncReport> {
  if (running) throw new Error('Ya hay una sincronización de precios en curso');
  running = true;
  const started = Date.now();
  const { db, dataDir, force = false, backfill = false, fetchImpl = fetch } = opts;
  // force: vuelve a descargar también los identificadores de MTGJSON aunque sean recientes.
  const log = opts.log ?? (() => {});
  const warnings: string[] = [];
  const dir = resolve(dataDir, 'prices');

  try {
    const { n: cards } = db.prepare('SELECT count(*) AS n FROM cards').get() as { n: number };
    if (cards === 0) {
      throw new Error('El catálogo está vacío. Ejecuta antes: npm run catalog:sync');
    }

    const report: PriceSyncReport = { status: 'done', warnings };

    // 1. Tipos de cambio (últimos 90 días, cubren también el historial inicial).
    log('Tipos de cambio del BCE…');
    try {
      const fx = await downloadOrUseCache(ECB_90D_URL, resolve(dir, 'ecb-90d.xml'), fetchImpl);
      if (fx.fromCache) warnings.push(`BCE sin conexión, se usa la copia guardada: ${fx.error}`);
      report.fx = {
        rates: saveFxRates(db, parseEcbXml(readFileSync(fx.file, 'utf8'))),
        fromCache: fx.fromCache,
      };
    } catch (err) {
      warnings.push(
        `Sin tipos de cambio: los precios en dólares no entrarán en la media (${(err as Error).message})`,
      );
    }

    // 2. Correspondencia MTGJSON → Scryfall (semanal, o si falta).
    const idsFile = resolve(dir, 'cardIdentifiers.csv.gz');
    const { n: mapped } = db.prepare('SELECT count(*) AS n FROM mtgjson_map').get() as {
      n: number;
    };
    if (force || mapped === 0 || fileAgeHours(idsFile) > IDENTIFIERS_MAX_AGE_HOURS) {
      log('Identificadores de MTGJSON…');
      try {
        const ids = await downloadOrUseCache(MTGJSON_IDENTIFIERS_URL, idsFile, fetchImpl);
        if (ids.fromCache)
          warnings.push(`MTGJSON (identificadores) sin conexión, se usa la copia guardada`);
        report.identifiers = {
          ...(await importMtgjsonIdentifiers(db, ids.file)),
          fromCache: ids.fromCache,
        };
      } catch (err) {
        warnings.push(`Sin identificadores de MTGJSON: ${(err as Error).message}`);
      }
    } else {
      report.identifiers = 'reused';
    }

    // 3. Guía de precios de Cardmarket.
    log('Guía de precios de Cardmarket…');
    try {
      const guide = await downloadOrUseCache(
        CARDMARKET_GUIDE_URL,
        resolve(dir, 'cardmarket-guide.json'),
        fetchImpl,
      );
      if (guide.fromCache) warnings.push('Cardmarket sin conexión, se usa la última guía guardada');
      report.cardmarket = { ...importCardmarketGuide(db, guide.file), fromCache: guide.fromCache };
    } catch (err) {
      report.cardmarket = null;
      warnings.push(
        `Sin guía de Cardmarket; se usará el precio de Cardmarket de MTGJSON (${(err as Error).message})`,
      );
    }

    // 4. Precios del día de MTGJSON.
    log('Precios del día de MTGJSON…');
    try {
      const today = await downloadOrUseCache(
        MTGJSON_TODAY_URL,
        resolve(dir, 'AllPricesToday.json.gz'),
        fetchImpl,
      );
      if (today.fromCache)
        warnings.push('MTGJSON sin conexión, se usan los últimos precios guardados');
      report.mtgjson = {
        ...(await importMtgjsonToday(db, today.file)),
        fromCache: today.fromCache,
      };
    } catch (err) {
      report.mtgjson = null;
      warnings.push(`Sin precios de MTGJSON: ${(err as Error).message}`);
    }

    // 5. Historial inicial (opcional): unos 90 días de AllPrices.
    if (backfill) {
      log('Historial de los últimos 90 días (puede tardar varios minutos)…');
      try {
        const all = await downloadOrUseCache(
          MTGJSON_ALL_URL,
          resolve(dir, 'AllPrices.json.gz'),
          fetchImpl,
        );
        report.backfill = await backfillHistory(db, all.file);
      } catch (err) {
        warnings.push(`No se pudo cargar el historial inicial: ${(err as Error).message}`);
      }
    }

    // 6. Historial del día con los dos precios de D1.
    const dates = [report.cardmarket?.date, report.mtgjson?.date].filter((d): d is string =>
      Boolean(d),
    );
    if (dates.length > 0) {
      const asOfDate = dates.sort().at(-1) as string;
      report.asOfDate = asOfDate;
      log(`Guardando los precios del ${asOfDate} de las cartas que superan el mínimo…`);
      report.day = finalizeDay(db, asOfDate);
    } else {
      warnings.push('No hay precios nuevos de ninguna fuente');
    }

    report.ms = Date.now() - started;
    report.warnings = withBlockHint(report.warnings);
    db.prepare(
      `INSERT INTO sync_state (source, remote_updated_at, local_file, imported_at, detail)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(source) DO UPDATE SET remote_updated_at = excluded.remote_updated_at,
         local_file = excluded.local_file, imported_at = excluded.imported_at, detail = excluded.detail`,
    ).run(SOURCE, report.asOfDate ?? null, dir, new Date().toISOString(), JSON.stringify(report));
    lastError = null;
    return report;
  } catch (err) {
    lastError = { at: new Date().toISOString(), message: (err as Error).message };
    throw err;
  } finally {
    running = false;
  }
}
