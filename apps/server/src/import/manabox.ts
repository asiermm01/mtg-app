import { type CollectionFinish, type Condition, FINISHES } from '../collection/service.js';
import type { Db } from '../db/connection.js';
import { parseCsvLine } from '../prices/mtgjson.js';

// Importación del CSV de ManaBox (R2, APP-07). Primero vista previa, después confirmación.
// Cada fila se identifica por su Scryfall ID; si falta, por set y número de coleccionista.

const CONDITION_MAP: Record<string, Condition> = {
  mint: 'MT',
  near_mint: 'NM',
  excellent: 'EX',
  good: 'GD',
  light_played: 'LP',
  lightly_played: 'LP',
  played: 'PL',
  poor: 'PO',
};

export interface ParsedRow {
  line: number;
  name: string;
  cardId: string | null;
  quantity: number;
  finish: CollectionFinish;
  condition: Condition;
  language: string;
  purchasePriceCents: number | null;
  problem: string | null;
}

export interface ImportPreview {
  format: 'manabox';
  rows: ParsedRow[];
  matched: number;
  unmatched: number;
  cards: number;
}

function header(columns: string[], ...names: string[]): number {
  const lower = columns.map((c) => c.trim().toLowerCase());
  for (const n of names) {
    const i = lower.indexOf(n);
    if (i >= 0) return i;
  }
  return -1;
}

export function previewManabox(db: Db, csv: string): ImportPreview {
  const lines = csv
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '');
  if (lines.length === 0) throw new Error('El archivo está vacío.');
  const cols = parseCsvLine(lines[0] as string);
  const idx = {
    name: header(cols, 'name'),
    set: header(cols, 'set code'),
    number: header(cols, 'collector number'),
    foil: header(cols, 'foil'),
    quantity: header(cols, 'quantity'),
    scryfall: header(cols, 'scryfall id'),
    condition: header(cols, 'condition'),
    language: header(cols, 'language'),
    price: header(cols, 'purchase price'),
    currency: header(cols, 'purchase price currency'),
  };
  if (idx.quantity < 0 || (idx.scryfall < 0 && (idx.set < 0 || idx.number < 0))) {
    throw new Error(
      'No parece un CSV de ManaBox: faltan las columnas Quantity y Scryfall ID (o Set code y Collector number).',
    );
  }

  const byId = db.prepare('SELECT id, finishes FROM cards WHERE id = ?');
  const bySetNumber = db.prepare(
    `SELECT id, finishes FROM cards WHERE set_code = ? AND collector_number = ?
     ORDER BY CASE lang WHEN ? THEN 0 WHEN 'en' THEN 1 ELSE 2 END LIMIT 1`,
  );

  const rows: ParsedRow[] = lines.slice(1).map((line, i) => {
    const f = parseCsvLine(line);
    const get = (k: number) => (k >= 0 ? (f[k] ?? '').trim() : '');
    const language = get(idx.language).toLowerCase() || 'en';
    const foil = get(idx.foil).toLowerCase();
    const finish: CollectionFinish =
      foil === 'foil' ? 'foil' : foil === 'etched' ? 'etched' : 'nonfoil';
    const quantity = Number.parseInt(get(idx.quantity), 10);
    const price = Number(get(idx.price).replace(',', '.'));
    const currency = get(idx.currency).toUpperCase() || 'EUR';

    let card = get(idx.scryfall)
      ? (byId.get(get(idx.scryfall)) as { id: string; finishes: string } | undefined)
      : undefined;
    if (!card && get(idx.set) && get(idx.number)) {
      card = bySetNumber.get(get(idx.set).toLowerCase(), get(idx.number), language) as
        | { id: string; finishes: string }
        | undefined;
    }

    let problem: string | null = null;
    if (!Number.isInteger(quantity) || quantity < 1) problem = 'Cantidad no válida';
    else if (!card) problem = 'Carta no encontrada en el catálogo (actualiza el catálogo)';
    else {
      const finishes = JSON.parse(card.finishes) as string[];
      if (finishes.length > 0 && !finishes.includes(finish))
        problem = `Esta edición no existe en ${finish}`;
    }

    return {
      line: i + 2,
      name: get(idx.name) || '(sin nombre)',
      cardId: card?.id ?? null,
      quantity: Number.isInteger(quantity) ? quantity : 0,
      finish: FINISHES.includes(finish) ? finish : 'nonfoil',
      condition: CONDITION_MAP[get(idx.condition).toLowerCase()] ?? 'NM',
      language,
      purchasePriceCents:
        get(idx.price) !== '' && Number.isFinite(price) && currency === 'EUR'
          ? Math.round(price * 100)
          : null,
      problem,
    };
  });

  const ok = rows.filter((r) => r.problem === null);
  return {
    format: 'manabox',
    rows,
    matched: ok.length,
    unmatched: rows.length - ok.length,
    cards: ok.reduce((sum, r) => sum + r.quantity, 0),
  };
}

/**
 * Importa las filas válidas. `add` suma a la colección; `replace` borra antes lo importado de ManaBox
 * (nunca lo añadido a mano). Devuelve el lote creado.
 */
export function commitManabox(
  db: Db,
  csv: string,
  opts: { filename: string; mode: 'add' | 'replace' },
): { batchId: number; imported: number; cards: number; skipped: number } {
  const preview = previewManabox(db, csv);
  const now = new Date().toISOString();
  return db.transaction(() => {
    if (opts.mode === 'replace') {
      db.prepare("DELETE FROM collection_items WHERE source = 'csv:manabox'").run();
    }
    const batch = db
      .prepare(
        `INSERT INTO import_batches (filename, format, mode, status, created_at, committed_at)
         VALUES (?, 'manabox', ?, 'committed', ?, ?)`,
      )
      .run(opts.filename, opts.mode, now, now);
    const batchId = Number(batch.lastInsertRowid);
    const insert = db.prepare(
      `INSERT INTO collection_items (card_id, quantity, finish, condition, language, purchase_price_cents,
         purchase_currency, source, import_batch_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'csv:manabox', ?, ?, ?)`,
    );
    let imported = 0;
    for (const r of preview.rows) {
      if (r.problem !== null || !r.cardId) continue;
      insert.run(
        r.cardId,
        r.quantity,
        r.finish,
        r.condition,
        r.language,
        r.purchasePriceCents,
        r.purchasePriceCents === null ? null : 'EUR',
        batchId,
        now,
        now,
      );
      imported++;
    }
    return { batchId, imported, cards: preview.cards, skipped: preview.unmatched };
  })();
}
