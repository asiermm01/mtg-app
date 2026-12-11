import { normalizeName } from '../catalog/normalize.js';
import type { Db } from '../db/connection.js';
import { proxyPriceCard } from '../favorites/alerts.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';
import { usdCentsToEur, usdPerEurOn } from '../prices/fx.js';

// Proxies a comprar (R6, APP-11). Una entrada por carta (oracle_id, D6) con edición preferida opcional.
// La alerta «baja del precio objetivo» se guarda en `alerts` y la evalúa el motor de APP-10.

export class ProxyError extends Error {}

export interface PlatformPrice {
  source: string;
  priceType: string;
  amountCents: number;
  currency: string;
  eurCents: number | null;
}

export interface ProxyItem {
  id: number;
  oracleId: string;
  name: string;
  deckName: string | null;
  priority: 1 | 2 | 3;
  targetPriceCents: number | null;
  preferredCardId: string | null;
  priceCardId: string | null;
  priceSet: string | null;
  cardmarketCents: number | null;
  platformAvgCents: number | null;
  /** Precio actual menos objetivo: negativo = ya está por debajo del objetivo. */
  distanceCents: number | null;
  /** Lo que ahorras si compras ahora frente al objetivo (positivo si está por debajo). */
  savingCents: number | null;
  belowTarget: boolean;
  platforms: PlatformPrice[];
  ownedQty: number;
  addedAt: string;
  purchasedAt: string | null;
}

export interface ProxyTotals {
  count: number;
  totalCurrentCents: number;
  totalTargetCents: number;
  unpriced: number;
  belowTarget: number;
}

export function proxyTotals(
  items: Array<
    Pick<ProxyItem, 'cardmarketCents' | 'platformAvgCents' | 'targetPriceCents' | 'belowTarget'>
  >,
): ProxyTotals {
  const t: ProxyTotals = {
    count: items.length,
    totalCurrentCents: 0,
    totalTargetCents: 0,
    unpriced: 0,
    belowTarget: 0,
  };
  for (const i of items) {
    const p = refPrice(i);
    if (p === null) t.unpriced++;
    else t.totalCurrentCents += p;
    if (i.targetPriceCents !== null) t.totalTargetCents += i.targetPriceCents;
    if (i.belowTarget) t.belowTarget++;
  }
  return t;
}

function syncTargetAlert(db: Db, id: number, target: number | null): void {
  db.prepare(
    "DELETE FROM alerts WHERE target_type = 'proxy' AND target_ref = ? AND kind = 'below_price'",
  ).run(String(id));
  if (target !== null && target > 0) {
    db.prepare(
      "INSERT INTO alerts (target_type, target_ref, kind, threshold, active) VALUES ('proxy', ?, 'below_price', ?, 1)",
    ).run(String(id), target);
  }
}

function validate(input: { priority?: number; targetPriceCents?: number | null }): void {
  if (input.priority !== undefined && ![1, 2, 3].includes(input.priority)) {
    throw new ProxyError('La prioridad debe ser 1 (alta), 2 (media) o 3 (baja).');
  }
  if (
    input.targetPriceCents !== undefined &&
    input.targetPriceCents !== null &&
    (!Number.isInteger(input.targetPriceCents) || input.targetPriceCents < 0)
  ) {
    throw new ProxyError('El precio objetivo debe ser una cantidad en céntimos, 0 o más.');
  }
}

export interface ProxyInput {
  oracleId: string;
  deckName?: string | null;
  priority?: 1 | 2 | 3;
  targetPriceCents?: number | null;
  preferredCardId?: string | null;
}

export function addProxy(db: Db, input: ProxyInput): number {
  validate(input);
  const exists = db.prepare('SELECT 1 FROM cards WHERE oracle_id = ? LIMIT 1').get(input.oracleId);
  if (!exists) throw new ProxyError('Carta no encontrada en el catálogo.');
  if (input.preferredCardId) {
    const ok = db
      .prepare('SELECT 1 FROM cards WHERE id = ? AND oracle_id = ?')
      .get(input.preferredCardId, input.oracleId);
    if (!ok) throw new ProxyError('La edición preferida no corresponde a esa carta.');
  }
  return db.transaction(() => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO proxy_wishlist (oracle_id, preferred_card_id, deck_name, priority, target_price_cents, added_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.oracleId,
          input.preferredCardId ?? null,
          input.deckName?.trim() || null,
          input.priority ?? 2,
          input.targetPriceCents ?? null,
          new Date().toISOString(),
        ).lastInsertRowid,
    );
    syncTargetAlert(db, id, input.targetPriceCents ?? null);
    return id;
  })();
}

export function updateProxy(
  db: Db,
  id: number,
  input: Partial<Omit<ProxyInput, 'oracleId'>>,
): boolean {
  validate(input);
  const row = db.prepare('SELECT oracle_id FROM proxy_wishlist WHERE id = ?').get(id) as
    | { oracle_id: string }
    | undefined;
  if (!row) return false;
  if (input.preferredCardId) {
    const ok = db
      .prepare('SELECT 1 FROM cards WHERE id = ? AND oracle_id = ?')
      .get(input.preferredCardId, row.oracle_id);
    if (!ok) throw new ProxyError('La edición preferida no corresponde a esa carta.');
  }
  const cols: Record<string, string> = {
    deckName: 'deck_name',
    priority: 'priority',
    targetPriceCents: 'target_price_cents',
    preferredCardId: 'preferred_card_id',
  };
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [k, col] of Object.entries(cols)) {
    const v = (input as Record<string, unknown>)[k];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      params.push(k === 'deckName' ? String(v ?? '').trim() || null : v);
    }
  }
  db.transaction(() => {
    if (sets.length)
      db.prepare(`UPDATE proxy_wishlist SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
    if (input.targetPriceCents !== undefined) syncTargetAlert(db, id, input.targetPriceCents);
  })();
  return true;
}

export function deleteProxy(db: Db, id: number): boolean {
  return db.transaction(() => {
    db.prepare("DELETE FROM alerts WHERE target_type = 'proxy' AND target_ref = ?").run(String(id));
    return db.prepare('DELETE FROM proxy_wishlist WHERE id = ?').run(id).changes > 0;
  })();
}

/** «Comprada»: crea la entrada en la colección con su precio de compra y la saca de la lista. */
export function markPurchased(
  db: Db,
  id: number,
  input: {
    cardId?: string;
    finish?: 'nonfoil' | 'foil' | 'etched';
    purchasePriceCents?: number | null;
    condition?: string;
    language?: string;
  },
): number {
  const p = db.prepare('SELECT oracle_id, purchased_at FROM proxy_wishlist WHERE id = ?').get(id) as
    | { oracle_id: string; purchased_at: string | null }
    | undefined;
  if (!p) throw new ProxyError('Proxy no encontrado.');
  if (p.purchased_at) throw new ProxyError('Esta carta ya está marcada como comprada.');
  const cardId = input.cardId ?? proxyPriceCard(db, id)?.cardId;
  if (!cardId) throw new ProxyError('Elige la edición que has comprado.');
  const ok = db
    .prepare('SELECT 1 FROM cards WHERE id = ? AND oracle_id = ?')
    .get(cardId, p.oracle_id);
  if (!ok) throw new ProxyError('La edición comprada no corresponde a esa carta.');
  validate({ targetPriceCents: input.purchasePriceCents ?? null });
  const now = new Date().toISOString();
  return db.transaction(() => {
    const itemId = Number(
      db
        .prepare(
          `INSERT INTO collection_items (card_id, quantity, finish, condition, language, purchase_price_cents,
             purchase_currency, source, notes, created_at, updated_at)
           VALUES (?, 1, ?, ?, ?, ?, ?, 'proxy', NULL, ?, ?)`,
        )
        .run(
          cardId,
          input.finish ?? 'nonfoil',
          input.condition ?? 'NM',
          input.language ?? 'en',
          input.purchasePriceCents ?? null,
          input.purchasePriceCents == null ? null : 'EUR',
          now,
          now,
        ).lastInsertRowid,
    );
    db.prepare(
      'UPDATE proxy_wishlist SET purchased_at = ?, collection_item_id = ? WHERE id = ?',
    ).run(now, itemId, id);
    db.prepare("UPDATE alerts SET active = 0 WHERE target_type = 'proxy' AND target_ref = ?").run(
      String(id),
    );
    return itemId;
  })();
}

export function listProxies(
  db: Db,
  opts: { includePurchased?: boolean; sort?: 'priority' | 'saving' | 'name' | 'price' } = {},
): ProxyItem[] {
  const price = currentPriceGetter(db);
  const platforms = db.prepare(
    `SELECT l.source_id, s.name, l.price_type, l.date, l.amount_cents, l.currency FROM price_latest l
     JOIN price_sources s ON s.id = l.source_id
     WHERE l.card_id = ? AND l.finish = 'nonfoil' AND (l.price_type = 'retail' OR l.price_type = 'trend')
     ORDER BY s.name`,
  );
  const rows = db
    .prepare(
      `SELECT p.*, (SELECT name FROM card_names n WHERE n.oracle_id = p.oracle_id) AS name,
              (SELECT COALESCE(SUM(ci.quantity), 0) FROM collection_items ci JOIN cards c ON c.id = ci.card_id
               WHERE c.oracle_id = p.oracle_id) AS owned
       FROM proxy_wishlist p ${opts.includePurchased ? '' : 'WHERE p.purchased_at IS NULL'}`,
    )
    .all() as Array<{
    id: number;
    oracle_id: string;
    preferred_card_id: string | null;
    deck_name: string | null;
    priority: 1 | 2 | 3;
    target_price_cents: number | null;
    added_at: string;
    purchased_at: string | null;
    name: string | null;
    owned: number;
  }>;
  const items = rows.map((r) => {
    const card = proxyPriceCard(db, r.id);
    const p = card
      ? price(card.cardId, 'nonfoil')
      : { cardmarketCents: null, platformAvgCents: null, date: null };
    const now = refPrice(p);
    const distance =
      now !== null && r.target_price_cents !== null ? now - r.target_price_cents : null;
    const set = card
      ? (
          db.prepare('SELECT set_code FROM cards WHERE id = ?').get(card.cardId) as {
            set_code: string;
          }
        ).set_code
      : null;
    const plats = card
      ? (
          platforms.all(card.cardId) as Array<{
            source_id: string;
            name: string;
            price_type: string;
            date: string;
            amount_cents: number;
            currency: string;
          }>
        ).map((s) => {
          const rate = s.currency === 'USD' ? usdPerEurOn(db, s.date) : null;
          return {
            source: s.name,
            priceType: s.price_type,
            amountCents: s.amount_cents,
            currency: s.currency,
            eurCents:
              s.currency === 'EUR'
                ? s.amount_cents
                : rate
                  ? usdCentsToEur(s.amount_cents, rate)
                  : null,
          };
        })
      : [];
    return {
      id: r.id,
      oracleId: r.oracle_id,
      name: r.name ?? card?.name ?? '(desconocida)',
      deckName: r.deck_name,
      priority: r.priority,
      targetPriceCents: r.target_price_cents,
      preferredCardId: r.preferred_card_id,
      priceCardId: card?.cardId ?? null,
      priceSet: set,
      cardmarketCents: p.cardmarketCents,
      platformAvgCents: p.platformAvgCents,
      distanceCents: distance,
      savingCents: distance === null ? null : -distance,
      belowTarget: distance !== null && distance <= 0,
      platforms: plats,
      ownedQty: r.owned,
      addedAt: r.added_at,
      purchasedAt: r.purchased_at,
    } satisfies ProxyItem;
  });
  const sort = opts.sort ?? 'priority';
  items.sort((a, b) => {
    if (sort === 'saving')
      return (
        (b.savingCents ?? Number.NEGATIVE_INFINITY) - (a.savingCents ?? Number.NEGATIVE_INFINITY)
      );
    if (sort === 'price') return (refPrice(b) ?? -1) - (refPrice(a) ?? -1);
    if (sort === 'name') return a.name.localeCompare(b.name);
    return a.priority - b.priority || a.name.localeCompare(b.name);
  });
  return items;
}

// ---------------------------------------------------------------------------
// Importación desde una lista de mazo en texto («1 Nombre de carta»).
// ---------------------------------------------------------------------------

export interface DeckLine {
  line: number;
  raw: string;
  quantity: number;
  name: string;
  oracleId: string | null;
  matchedName: string | null;
  ownedQty: number;
  alreadyListed: boolean;
}

const SECTION =
  /^(deck|mazo|commander|comandante|companion|compañero|sideboard|banquillo|maybeboard|main|mainboard|tokens?)\s*:?\s*$/i;

/** Separa cantidad y nombre. Acepta «1 Nombre», «1x Nombre», «Nombre», y quita «(SET) 123», «*F*» y etiquetas. */
export function parseDeckLine(raw: string): { quantity: number; name: string } | null {
  let s = raw.trim();
  if (!s || s.startsWith('//') || s.startsWith('#') || SECTION.test(s)) return null;
  s = s.replace(/^SB:\s*/i, '');
  const m = s.match(/^(\d+)\s*x?\s+(.+)$/i);
  const quantity = m ? Number(m[1]) : 1;
  let name = (m ? m[2] : s) as string;
  name = name
    .replace(/\s+\*[^*]+\*\s*/g, ' ')
    .replace(/\s+#\S+/g, ' ')
    .replace(/\s+\([A-Za-z0-9]{2,6}\)(\s+[A-Za-z0-9★-]+)?\s*$/, '')
    .replace(/\s+\[[^\]]+\]\s*$/, '')
    .trim();
  if (!name || quantity < 1) return null;
  return { quantity, name };
}

export function previewDeckList(db: Db, text: string): DeckLine[] {
  const exact = db.prepare(
    "SELECT oracle_id, name FROM card_names WHERE kind = 'card' AND norm_name = ?",
  );
  const prefix = db.prepare(
    "SELECT oracle_id, name FROM card_names WHERE kind = 'card' AND norm_name LIKE ? LIMIT 20",
  );
  const owned = db.prepare(
    'SELECT COALESCE(SUM(ci.quantity), 0) AS q FROM collection_items ci JOIN cards c ON c.id = ci.card_id WHERE c.oracle_id = ?',
  );
  const listed = db.prepare(
    'SELECT 1 FROM proxy_wishlist WHERE oracle_id = ? AND purchased_at IS NULL LIMIT 1',
  );
  const out: DeckLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const parsed = parseDeckLine(raw);
    if (!parsed) return;
    const norm = normalizeName(parsed.name);
    let match = exact.get(norm) as { oracle_id: string; name: string } | undefined;
    if (!match) {
      // Cartas de dos caras escritas solo con la primera cara.
      match = (prefix.all(`${norm} %`) as Array<{ oracle_id: string; name: string }>).find(
        (r) => normalizeName(r.name.split(' // ')[0] ?? '') === norm,
      );
    }
    out.push({
      line: i + 1,
      raw: raw.trim(),
      quantity: parsed.quantity,
      name: parsed.name,
      oracleId: match?.oracle_id ?? null,
      matchedName: match?.name ?? null,
      ownedQty: match ? (owned.get(match.oracle_id) as { q: number }).q : 0,
      alreadyListed: match ? Boolean(listed.get(match.oracle_id)) : false,
    });
  });
  return out;
}

/** Añade como proxies las cartas encontradas que no tengo ni están ya en la lista. */
export function importDeckList(
  db: Db,
  text: string,
  opts: { deckName?: string | null; priority?: 1 | 2 | 3 },
): { added: number; skippedOwned: number; skippedListed: number; notFound: number } {
  const lines = previewDeckList(db, text);
  const result = { added: 0, skippedOwned: 0, skippedListed: 0, notFound: 0 };
  const seen = new Set<string>();
  db.transaction(() => {
    for (const l of lines) {
      if (!l.oracleId) {
        result.notFound++;
        continue;
      }
      if (seen.has(l.oracleId)) continue;
      seen.add(l.oracleId);
      if (l.ownedQty > 0) result.skippedOwned++;
      else if (l.alreadyListed) result.skippedListed++;
      else {
        addProxy(db, {
          oracleId: l.oracleId,
          deckName: opts.deckName ?? null,
          priority: opts.priority ?? 2,
        });
        result.added++;
      }
    }
  })();
  return result;
}
