import type { Db } from '../db/connection.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';
import { type AlertRow, alertsFor } from './alerts.js';

// Favoritos (R5, APP-10): cualquier carta, esté o no en la colección. Entran siempre en las revisiones (APP-08).

type Finish = 'nonfoil' | 'foil' | 'etched';

export interface Favorite {
  cardId: string;
  finish: Finish;
  name: string;
  setCode: string;
  collectorNumber: string;
  imageSmall: string | null;
  addedAt: string;
  priceAtAddCents: number | null;
  cardmarketCents: number | null;
  platformAvgCents: number | null;
  changeCents: number | null;
  changeBasisPoints: number | null;
  note: string | null;
  inCollection: number;
  alerts: AlertRow[];
}

export class FavoriteError extends Error {}

export function favoriteRef(cardId: string, finish: Finish): string {
  return `${cardId}|${finish}`;
}

export function addFavorite(
  db: Db,
  cardId: string,
  finish: Finish,
  note: string | null = null,
): void {
  const card = db.prepare('SELECT finishes FROM cards WHERE id = ?').get(cardId) as
    | { finishes: string }
    | undefined;
  if (!card) throw new FavoriteError('Carta no encontrada en el catálogo.');
  const finishes = JSON.parse(card.finishes) as string[];
  if (finishes.length > 0 && !finishes.includes(finish))
    throw new FavoriteError(`Esta edición no existe en ${finish}.`);
  const price = refPrice(currentPriceGetter(db)(cardId, finish));
  db.prepare(
    `INSERT INTO favorites (card_id, finish, added_at, price_at_add_cents, note) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(card_id, finish) DO NOTHING`,
  ).run(cardId, finish, new Date().toISOString(), price, note);
}

export function updateFavoriteNote(
  db: Db,
  cardId: string,
  finish: Finish,
  note: string | null,
): boolean {
  return (
    db
      .prepare('UPDATE favorites SET note = ? WHERE card_id = ? AND finish = ?')
      .run(note, cardId, finish).changes > 0
  );
}

export function removeFavorite(db: Db, cardId: string, finish: Finish): boolean {
  return db.transaction(() => {
    db.prepare("DELETE FROM alerts WHERE target_type = 'favorite' AND target_ref = ?").run(
      favoriteRef(cardId, finish),
    );
    return (
      db.prepare('DELETE FROM favorites WHERE card_id = ? AND finish = ?').run(cardId, finish)
        .changes > 0
    );
  })();
}

export function isFavorite(db: Db, cardId: string): Finish[] {
  return (
    db.prepare('SELECT finish FROM favorites WHERE card_id = ?').all(cardId) as Array<{
      finish: Finish;
    }>
  ).map((r) => r.finish);
}

export function listFavorites(db: Db): Favorite[] {
  const price = currentPriceGetter(db);
  const rows = db
    .prepare(
      `SELECT f.card_id, f.finish, f.added_at, f.price_at_add_cents, f.note, c.name, c.set_code, c.collector_number,
              c.image_uris,
              (SELECT COALESCE(SUM(quantity), 0) FROM collection_items ci WHERE ci.card_id = f.card_id AND ci.finish = f.finish) AS qty
       FROM favorites f JOIN cards c ON c.id = f.card_id ORDER BY c.name`,
    )
    .all() as Array<{
    card_id: string;
    finish: Finish;
    added_at: string;
    price_at_add_cents: number | null;
    note: string | null;
    name: string;
    set_code: string;
    collector_number: string;
    image_uris: string | null;
    qty: number;
  }>;
  return rows.map((r) => {
    const p = price(r.card_id, r.finish);
    const now = refPrice(p);
    const change =
      now !== null && r.price_at_add_cents !== null ? now - r.price_at_add_cents : null;
    let image: string | null = null;
    try {
      const parsed = r.image_uris
        ? (JSON.parse(r.image_uris) as { front?: Record<string, string> })
        : null;
      image = parsed?.front?.small ?? null;
    } catch {
      image = null;
    }
    return {
      cardId: r.card_id,
      finish: r.finish,
      name: r.name,
      setCode: r.set_code,
      collectorNumber: r.collector_number,
      imageSmall: image,
      addedAt: r.added_at,
      priceAtAddCents: r.price_at_add_cents,
      cardmarketCents: p.cardmarketCents,
      platformAvgCents: p.platformAvgCents,
      changeCents: change,
      changeBasisPoints:
        change !== null && r.price_at_add_cents
          ? Math.round((change / r.price_at_add_cents) * 10_000)
          : null,
      note: r.note,
      inCollection: r.qty,
      alerts: alertsFor(db, 'favorite', favoriteRef(r.card_id, r.finish)),
    };
  });
}
