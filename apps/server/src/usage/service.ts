import { normalizeName } from '../catalog/normalize.js';
import type { Db } from '../db/connection.js';

// Tendencias de uso (R7, APP-12). Fuentes aprobadas (SPEC.md, sección 6.4):
// - Scryfall: el campo edhrec_rank de los datos masivos que ya descargamos (popularidad en Commander).
//   Se guarda una foto por cada actualización del catálogo.
// - Importación manual: cuotas de arquetipos y uso de cartas pegados como CSV.
// No se extrae nada de EDHREC, MTGGoldfish ni MTGTop8: no hemos encontrado permiso documentado.

export const SCRYFALL_RANK = {
  source: 'scryfall',
  format: 'commander',
  metric: 'edhrec_rank',
} as const;

/** Guarda el rango EDHREC (cuanto más bajo, más popular) de cada carta en la fecha del catálogo. */
export function recordEdhrecRanks(db: Db, ranks: Map<string, number>, date: string): number {
  const insert = db.prepare(
    `INSERT INTO usage_series (oracle_id, source, format, date, metric, value) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(oracle_id, source, format, date, metric) DO UPDATE SET value = excluded.value`,
  );
  db.transaction(() => {
    for (const [oracleId, rank] of ranks) {
      insert.run(
        oracleId,
        SCRYFALL_RANK.source,
        SCRYFALL_RANK.format,
        date,
        SCRYFALL_RANK.metric,
        rank,
      );
    }
  })();
  return ranks.size;
}

export interface RankMover {
  oracleId: string;
  name: string;
  fromDate: string;
  toDate: string;
  fromRank: number;
  toRank: number;
  /** Puestos ganados (positivo = más popular). */
  gained: number;
}

/**
 * Cartas que más suben en popularidad de Commander entre la última foto y la más reciente con al menos
 * `days` días de antigüedad. `maxRank` limita a cartas que ya son relevantes (evita saltos en la cola).
 */
export function risingCommanderCards(
  db: Db,
  opts: { days: number; maxRank: number; limit: number },
): { latestDate: string | null; baseDate: string | null; cards: RankMover[] } {
  const latest = (
    db
      .prepare('SELECT MAX(date) AS d FROM usage_series WHERE source = ? AND metric = ?')
      .get(SCRYFALL_RANK.source, SCRYFALL_RANK.metric) as { d: string | null }
  ).d;
  if (!latest) return { latestDate: null, baseDate: null, cards: [] };
  const base = (
    db
      .prepare(
        `SELECT MAX(date) AS d FROM usage_series WHERE source = ? AND metric = ? AND date <= date(?, ?)`,
      )
      .get(SCRYFALL_RANK.source, SCRYFALL_RANK.metric, latest, `-${opts.days} days`) as {
      d: string | null;
    }
  ).d;
  if (!base) return { latestDate: latest, baseDate: null, cards: [] };
  const rows = db
    .prepare(
      `SELECT now.oracle_id, n.name, old.value AS from_rank, now.value AS to_rank
       FROM usage_series now
       JOIN usage_series old ON old.oracle_id = now.oracle_id AND old.source = now.source
         AND old.format = now.format AND old.metric = now.metric AND old.date = ?
       LEFT JOIN card_names n ON n.oracle_id = now.oracle_id
       WHERE now.source = ? AND now.metric = ? AND now.date = ? AND now.value <= ? AND old.value > now.value
       ORDER BY (old.value - now.value) DESC LIMIT ?`,
    )
    .all(
      base,
      SCRYFALL_RANK.source,
      SCRYFALL_RANK.metric,
      latest,
      opts.maxRank,
      opts.limit,
    ) as Array<{
    oracle_id: string;
    name: string | null;
    from_rank: number;
    to_rank: number;
  }>;
  return {
    latestDate: latest,
    baseDate: base,
    cards: rows.map((r) => ({
      oracleId: r.oracle_id,
      name: r.name ?? r.oracle_id,
      fromDate: base,
      toDate: latest,
      fromRank: r.from_rank,
      toRank: r.to_rank,
      gained: r.from_rank - r.to_rank,
    })),
  };
}

// ---------------------------------------------------------------------------
// Importación manual (CSV pegado): arquetipos y uso de cartas.
// ---------------------------------------------------------------------------

export class UsageImportError extends Error {}

function splitCsv(line: string): string[] {
  const sep = line.includes(';') && !line.includes(',') ? ';' : line.includes('\t') ? '\t' : ',';
  return line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
}

function parseShare(v: string): number | null {
  const s = v.replace('%', '').replace(',', '.').trim();
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  // Acepta 12,5 % o 0,125.
  return v.includes('%') || n > 1 ? n / 100 : n;
}

/**
 * Cuotas de metajuego: «arquetipo, cuota» por línea (cuota en % o entre 0 y 1).
 * Todas las filas se guardan con el formato, la fecha y la fuente indicados.
 */
export function importArchetypeShares(
  db: Db,
  text: string,
  opts: { format: string; date: string; source?: string },
): { imported: number; errors: string[] } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.date))
    throw new UsageImportError('La fecha debe ser AAAA-MM-DD.');
  if (!opts.format.trim()) throw new UsageImportError('Indica el formato (modern, commander…).');
  const insert = db.prepare(
    `INSERT INTO archetype_series (archetype, source, format, date, share) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(archetype, source, format, date) DO UPDATE SET share = excluded.share`,
  );
  const errors: string[] = [];
  let imported = 0;
  db.transaction(() => {
    text.split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim();
      if (!line || /^arquetipo|^archetype/i.test(line)) return;
      // Con coma como separador, «12,5%» llega partido en dos celdas: se vuelve a unir.
      const [name, ...rest] = splitCsv(line);
      const share = parseShare(rest.join(','));
      if (!name || share === null || share > 1) {
        errors.push(`Línea ${i + 1}: «${line}» no tiene un arquetipo y una cuota válidos.`);
        return;
      }
      insert.run(
        name,
        opts.source?.trim() || 'manual',
        opts.format.trim().toLowerCase(),
        opts.date,
        share,
      );
      imported++;
    });
  })();
  return { imported, errors };
}

/** Uso de cartas: «carta, número de mazos» por línea; se guarda como métrica «decks». */
export function importCardUsage(
  db: Db,
  text: string,
  opts: { format: string; date: string; source?: string },
): { imported: number; errors: string[] } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.date))
    throw new UsageImportError('La fecha debe ser AAAA-MM-DD.');
  const find = db.prepare("SELECT oracle_id FROM card_names WHERE kind = 'card' AND norm_name = ?");
  const insert = db.prepare(
    `INSERT INTO usage_series (oracle_id, source, format, date, metric, value) VALUES (?, ?, ?, ?, 'decks', ?)
     ON CONFLICT(oracle_id, source, format, date, metric) DO UPDATE SET value = excluded.value`,
  );
  const errors: string[] = [];
  let imported = 0;
  db.transaction(() => {
    text.split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim();
      if (!line || /^carta|^card/i.test(line)) return;
      const [name, ...rest] = splitCsv(line);
      const n = Number(rest.join(',').replace(',', '.'));
      const match = name
        ? (find.get(normalizeName(name)) as { oracle_id: string } | undefined)
        : undefined;
      if (!match || rest.join('').trim() === '' || !Number.isFinite(n) || n < 0) {
        errors.push(`Línea ${i + 1}: «${line}» no se ha reconocido.`);
        return;
      }
      insert.run(
        match.oracle_id,
        opts.source?.trim() || 'manual',
        opts.format.trim().toLowerCase(),
        opts.date,
        n,
      );
      imported++;
    });
  })();
  return { imported, errors };
}

export interface ArchetypeTrend {
  archetype: string;
  format: string;
  source: string;
  date: string;
  share: number;
  previousDate: string | null;
  previousShare: number | null;
  change: number | null;
}

/** Última cuota de cada arquetipo y su cambio frente a la medición anterior de la misma fuente. */
export function archetypeTrends(db: Db, format?: string): ArchetypeTrend[] {
  const rows = db
    .prepare(
      `SELECT a.archetype, a.format, a.source, a.date, a.share,
              (SELECT p.date FROM archetype_series p WHERE p.archetype = a.archetype AND p.format = a.format
                 AND p.source = a.source AND p.date < a.date ORDER BY p.date DESC LIMIT 1) AS prev_date,
              (SELECT p.share FROM archetype_series p WHERE p.archetype = a.archetype AND p.format = a.format
                 AND p.source = a.source AND p.date < a.date ORDER BY p.date DESC LIMIT 1) AS prev_share
       FROM archetype_series a
       WHERE a.date = (SELECT MAX(x.date) FROM archetype_series x WHERE x.format = a.format AND x.source = a.source)
         ${format ? 'AND a.format = ?' : ''}
       ORDER BY a.format, a.share DESC`,
    )
    .all(...(format ? [format] : [])) as Array<{
    archetype: string;
    format: string;
    source: string;
    date: string;
    share: number;
    prev_date: string | null;
    prev_share: number | null;
  }>;
  return rows.map((r) => ({
    archetype: r.archetype,
    format: r.format,
    source: r.source,
    date: r.date,
    share: r.share,
    previousDate: r.prev_date,
    previousShare: r.prev_share,
    change: r.prev_share === null ? null : r.share - r.prev_share,
  }));
}

/** Serie de uso de una carta (para gráficos y para la explicación de variaciones de APP-09). */
export function cardUsageSeries(
  db: Db,
  oracleId: string,
): Array<{ source: string; format: string; date: string; metric: string; value: number }> {
  return db
    .prepare(
      'SELECT source, format, date, metric, value FROM usage_series WHERE oracle_id = ? ORDER BY date',
    )
    .all(oracleId) as Array<{
    source: string;
    format: string;
    date: string;
    metric: string;
    value: number;
  }>;
}
