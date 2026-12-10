import type { Db } from '../db/connection.js';
import { normalizeName, trigramSimilarity, trigrams } from './normalize.js';

export interface CardNameMatch {
  oracleId: string;
  name: string;
  kind: string;
  score: number;
}

interface Candidate {
  oracle_id: string;
  name: string;
  norm_name: string;
  kind: string;
}

const CANDIDATE_LIMIT = 300;

const KIND_PENALTY: Record<string, number> = {
  card: 0,
  other: 0.2,
  token: 0.3,
  art_series: 1,
};

/** Parte de los trigramas de la consulta que aparecen en el nombre (0 a 1). */
function coverage(query: string, name: string): number {
  const tq = trigrams(query);
  if (tq.length === 0) return 0;
  const tn = new Set(trigrams(name));
  return tq.filter((t) => tn.has(t)).length / tq.length;
}

/** true si cada palabra de la consulta es el comienzo de alguna palabra del nombre. */
function wordsArePrefixes(query: string, name: string): boolean {
  const nameWords = name.split(' ');
  return query.split(' ').every((q) => nameWords.some((w) => w.startsWith(q)));
}

/**
 * Puntúa una cara de carta frente a la consulta. Una coincidencia al principio de una palabra
 * («etali» en «Etali's Favor») vale mucho más que dentro de otra («etali» en «Retaliate»).
 */
function scoreFace(query: string, face: string): number {
  let s = 0.6 * coverage(query, face) + 0.4 * trigramSimilarity(query, face);
  if (face === query) s += 1;
  else if (face.startsWith(query)) s += 0.5;
  else if (` ${face}`.includes(` ${query}`)) s += 0.35;
  else if (face.includes(query)) s += 0.1;
  if (face !== query && wordsArePrefixes(query, face)) s += 0.2;
  return s;
}

/**
 * Puntúa un nombre frente a la consulta. Tiene en cuenta cada cara de las cartas dobles
 * ("Delver of Secrets // Insectile Aberration") y el nombre completo.
 */
function scoreCandidate(query: string, candidate: Candidate): number {
  const faces = candidate.name.split(' // ').map(normalizeName);
  let best = scoreFace(query, candidate.norm_name);
  for (const face of faces) {
    best = Math.max(best, scoreFace(query, face));
  }
  return best - (KIND_PENALTY[candidate.kind] ?? 0);
}

/** Búsqueda de cartas por nombre, tolerante a erratas, tildes y signos. */
export function searchCardNames(db: Db, rawQuery: string, limit = 10): CardNameMatch[] {
  const query = normalizeName(rawQuery);
  if (query.length === 0) return [];

  let candidates: Candidate[];
  if (query.length < 3) {
    // Demasiado corta para trigramas: búsqueda por prefijo.
    candidates = db
      .prepare(
        'SELECT oracle_id, name, norm_name, kind FROM card_names WHERE norm_name LIKE ? ORDER BY length(norm_name) LIMIT ?',
      )
      .all(`${query}%`, CANDIDATE_LIMIT) as Candidate[];
  } else {
    // Cualquier trigrama de la consulta sirve para encontrar candidatos; luego se puntúan.
    const match = trigrams(query)
      .map((t) => `"${t}"`)
      .join(' OR ');
    candidates = db
      .prepare(
        `SELECT n.oracle_id, n.name, n.norm_name, n.kind
         FROM card_names_fts f JOIN card_names n ON n.rowid = f.rowid
         WHERE card_names_fts MATCH ?
         ORDER BY f.rank
         LIMIT ?`,
      )
      .all(match, CANDIDATE_LIMIT) as Candidate[];
  }

  return candidates
    .map((c) => ({
      oracleId: c.oracle_id,
      name: c.name,
      kind: c.kind,
      score: scoreCandidate(query, c),
    }))
    .filter((m) => m.score >= 0.35)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((m) => ({ ...m, score: Math.round(m.score * 1000) / 1000 }));
}

export interface CardRecord {
  id: string;
  oracleId: string;
  name: string;
  lang: string;
  setCode: string;
  setName: string;
  collectorNumber: string;
  rarity: string;
  layout: string;
  finishes: string[];
  imageUris: unknown;
  releasedAt: string | null;
}

const CARD_COLUMNS = `id, oracle_id, name, lang, set_code, set_name, collector_number, rarity, layout,
  finishes, image_uris, released_at`;

interface CardDbRow {
  id: string;
  oracle_id: string;
  name: string;
  lang: string;
  set_code: string;
  set_name: string;
  collector_number: string;
  rarity: string;
  layout: string;
  finishes: string;
  image_uris: string | null;
  released_at: string | null;
}

function toRecord(row: CardDbRow): CardRecord {
  return {
    id: row.id,
    oracleId: row.oracle_id,
    name: row.name,
    lang: row.lang,
    setCode: row.set_code,
    setName: row.set_name,
    collectorNumber: row.collector_number,
    rarity: row.rarity,
    layout: row.layout,
    finishes: JSON.parse(row.finishes) as string[],
    imageUris: row.image_uris ? JSON.parse(row.image_uris) : null,
    releasedAt: row.released_at,
  };
}

export function getCard(db: Db, id: string): CardRecord | null {
  const row = db.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE id = ?`).get(id) as
    | CardDbRow
    | undefined;
  return row ? toRecord(row) : null;
}

/** Busca una impresión por edición y número; prefiere el idioma pedido, si no el inglés. */
export function getCardBySetNumber(
  db: Db,
  setCode: string,
  collectorNumber: string,
  lang = 'en',
): CardRecord | null {
  const row = db
    .prepare(
      `SELECT ${CARD_COLUMNS} FROM cards
       WHERE set_code = ? COLLATE NOCASE AND collector_number = ?
       ORDER BY (lang = ?) DESC, (lang = 'en') DESC
       LIMIT 1`,
    )
    .get(setCode, collectorNumber, lang) as CardDbRow | undefined;
  return row ? toRecord(row) : null;
}

/** Todas las impresiones de una carta, de la más reciente a la más antigua. */
export function getPrintings(db: Db, oracleId: string): CardRecord[] {
  const rows = db
    .prepare(
      `SELECT ${CARD_COLUMNS} FROM cards WHERE oracle_id = ?
       ORDER BY released_at DESC, set_code, collector_number`,
    )
    .all(oracleId) as CardDbRow[];
  return rows.map(toRecord);
}
