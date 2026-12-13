import type { Db } from '../db/connection.js';
import { listPlatforms, netIncome, type Platform } from '../platforms/service.js';
import { FINISH_CODE, type Finish } from '../prices/compute.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';
import { readSetting } from '../prices/store.js';
import { SCRYFALL_RANK } from '../usage/service.js';

// Realidad › Cartas vendibles (APP-24). Todo se calcula con la colección y los últimos precios guardados:
// sin descargas ni IA. Una carta (oracle_id, todas sus ediciones, acabados e idiomas) es vendible si tengo
// más de una unidad. Ventas fuertes: copias de sellStrongMinCents o más; bulk: el resto.

export class SellableError extends Error {}

export type Hint = 'sell_soon' | 'can_wait' | null;
export type LotGrouping = 'color' | 'type' | 'set' | 'commander';

export interface Copy {
  sig: string;
  cardId: string;
  oracleId: string;
  name: string;
  setCode: string;
  setName: string;
  collectorNumber: string;
  rarity: string;
  finish: Finish;
  language: string;
  condition: string;
  units: number;
  reserved: number;
  refCents: number | null;
  image: string | null;
  colors: string[];
  typeLine: string | null;
  cardmarketId: number | null;
}

export interface StrongItem extends Omit<Copy, 'units' | 'reserved'> {
  quantity: number;
  suggestedCents: number;
  netUnitCents: number;
  change30Bp: number | null;
  hint: Hint;
}

export interface PendingCard {
  oracleId: string;
  name: string;
  totalUnits: number;
  maxRefCents: number;
  reason: 'new' | 'new_copies';
  previousKept: Record<string, number> | null;
  copies: Array<Omit<Copy, 'reserved'>>;
}

export interface LotUnit {
  sig: string;
  cardId: string;
  name: string;
  setCode: string;
  finish: Finish;
  language: string;
  condition: string;
  quantity: number;
  refCents: number | null;
}

export interface Lot {
  key: string;
  title: string;
  units: number;
  refTotalCents: number;
  suggestedCents: number;
  items: LotUnit[];
}

export interface SellableOverview {
  settings: { strongMinCents: number; listDiscountBp: number; lotPctBp: number; lotSize: number };
  pending: PendingCard[];
  strong: StrongItem[];
  strongTotals: { units: number; refCents: number; netCents: number };
  bulk: LotUnit[];
  bulkTotals: { units: number; refCents: number; suggestedCents: number };
  lots: Lot[];
  grouping: LotGrouping;
  unlottedUnits: number;
  noSell: Array<{ oracleId: string; name: string }>;
  priceDate: string | null;
}

export const sigOf = (c: { cardId: string; finish: string; language: string; condition: string }) =>
  `${c.cardId}|${c.finish}|${c.language}|${c.condition}`;

function parseSig(sig: string) {
  const [cardId, finish, language, condition] = sig.split('|');
  return { cardId, finish: finish as Finish, language, condition };
}

function imageOf(json: string | null): string | null {
  if (!json) return null;
  try {
    const p = JSON.parse(json) as { front?: Record<string, string> };
    return p.front?.normal ?? p.front?.small ?? null;
  } catch {
    return null;
  }
}

export function sellSettings(db: Db) {
  return {
    strongMinCents: readSetting(db, 'sellStrongMinCents', 300),
    listDiscountBp: readSetting(db, 'sellListDiscountBp', 300),
    lotPctBp: readSetting(db, 'sellBulkLotPctBp', 5000),
    lotSize: readSetting(db, 'sellBulkLotSize', 25),
  };
}

/** Todas las copias de la colección agrupadas por firma, con precio y unidades ya publicadas. */
export function loadCopies(db: Db): Copy[] {
  const rows = db
    .prepare(
      `SELECT ci.card_id, ci.finish, ci.language, ci.condition, SUM(ci.quantity) AS units,
              c.oracle_id, c.name, c.set_code, c.set_name, c.collector_number, c.rarity,
              c.color_identity, c.type_line, c.image_uris, c.cardmarket_id
       FROM collection_items ci JOIN cards c ON c.id = ci.card_id
       GROUP BY ci.card_id, ci.finish, ci.language, ci.condition`,
    )
    .all() as Array<{
    card_id: string;
    finish: Finish;
    language: string;
    condition: string;
    units: number;
    oracle_id: string;
    name: string;
    set_code: string;
    set_name: string;
    collector_number: string;
    rarity: string;
    color_identity: string;
    type_line: string | null;
    image_uris: string | null;
    cardmarket_id: number | null;
  }>;
  const reserved = new Map(
    (
      db
        .prepare(
          `SELECT i.card_id, i.finish, i.language, i.condition, SUM(i.quantity) AS q
           FROM sale_listing_items i JOIN sale_listings l ON l.id = i.listing_id
           WHERE l.status = 'listed' GROUP BY i.card_id, i.finish, i.language, i.condition`,
        )
        .all() as Array<{
        card_id: string;
        finish: string;
        language: string;
        condition: string;
        q: number;
      }>
    ).map((r) => [sigOf({ cardId: r.card_id, ...r }), r.q]),
  );
  const price = currentPriceGetter(db);
  return rows.map((r) => {
    const sig = sigOf({ cardId: r.card_id, ...r });
    let colors: string[] = [];
    try {
      colors = JSON.parse(r.color_identity) as string[];
    } catch {
      colors = [];
    }
    return {
      sig,
      cardId: r.card_id,
      oracleId: r.oracle_id,
      name: r.name,
      setCode: r.set_code,
      setName: r.set_name,
      collectorNumber: r.collector_number,
      rarity: r.rarity,
      finish: r.finish,
      language: r.language,
      condition: r.condition,
      units: r.units,
      reserved: reserved.get(sig) ?? 0,
      refCents: refPrice(price(r.card_id, r.finish)),
      image: imageOf(r.image_uris),
      colors,
      typeLine: r.type_line,
      cardmarketId: r.cardmarket_id,
    };
  });
}

interface Choice {
  noSell: boolean;
  kept: Record<string, number>;
  snapshot: Record<string, number>;
}

function loadChoices(db: Db): Map<string, Choice> {
  const rows = db
    .prepare('SELECT oracle_id, no_sell, kept, snapshot FROM keep_choices')
    .all() as Array<{
    oracle_id: string;
    no_sell: number;
    kept: string;
    snapshot: string;
  }>;
  return new Map(
    rows.map((r) => [
      r.oracle_id,
      { noSell: r.no_sell === 1, kept: JSON.parse(r.kept), snapshot: JSON.parse(r.snapshot) },
    ]),
  );
}

/** Variación a ~30 días del precio de referencia de una carta y acabado (puntos básicos). */
function change30Getter(db: Db) {
  const latest = db.prepare(
    `SELECT ph.day, ph.cardmarket_cents AS cm, ph.platform_avg_cents AS avg FROM card_keys k
     JOIN price_history ph ON ph.card_key = k.key AND ph.finish = ?
     WHERE k.card_id = ? ORDER BY ph.day DESC LIMIT 1`,
  );
  const past = db.prepare(
    `SELECT ph.cardmarket_cents AS cm, ph.platform_avg_cents AS avg FROM card_keys k
     JOIN price_history ph ON ph.card_key = k.key AND ph.finish = ?
     WHERE k.card_id = ? AND ph.day <= ? AND ph.day >= ? ORDER BY ph.day DESC LIMIT 1`,
  );
  type P = { day?: number; cm: number | null; avg: number | null };
  return (cardId: string, finish: Finish): number | null => {
    const now = latest.get(FINISH_CODE[finish], cardId) as (P & { day: number }) | undefined;
    if (!now) return null;
    const then = past.get(FINISH_CODE[finish], cardId, now.day - 30, now.day - 45) as P | undefined;
    if (!then) return null;
    const [a, b] = now.cm !== null && then.cm !== null ? [then.cm, now.cm] : [then.avg, now.avg];
    if (a === null || b === null || a <= 0) return null;
    return Math.round(((b - a) * 10_000) / a);
  };
}

export function hintFor(change30Bp: number | null): Hint {
  if (change30Bp === null) return null;
  if (change30Bp <= -1000) return 'sell_soon';
  if (change30Bp >= 1000) return 'can_wait';
  return null;
}

/** Precio sugerido de publicación: ligeramente por debajo de la referencia. */
export function suggestedPrice(refCents: number, discountBp: number): number {
  return Math.max(1, Math.round((refCents * (10_000 - discountBp)) / 10_000));
}

function colorKey(colors: string[]): [string, string] {
  if (colors.length === 0) return ['C', 'Incoloras'];
  if (colors.length > 1) return ['M', 'Multicolor'];
  const names: Record<string, string> = {
    W: 'Blancas',
    U: 'Azules',
    B: 'Negras',
    R: 'Rojas',
    G: 'Verdes',
  };
  const c = colors[0] ?? 'C';
  return [c, names[c] ?? c];
}

function typeKey(typeLine: string | null): [string, string] {
  const t = (typeLine ?? '').split(' // ')[0] ?? '';
  if (t.includes('Land')) return ['land', 'Tierras'];
  if (t.includes('Creature')) return ['creature', 'Criaturas'];
  if (t.includes('Planeswalker')) return ['planeswalker', 'Planeswalkers'];
  if (t.includes('Instant') || t.includes('Sorcery')) return ['spell', 'Instantáneos y conjuros'];
  if (t.includes('Artifact')) return ['artifact', 'Artefactos'];
  if (t.includes('Enchantment')) return ['enchantment', 'Encantamientos'];
  return ['other', 'Otras'];
}

export const COMMANDER_STAPLE_RANK = 3000;

function latestRanks(db: Db): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT oracle_id, value FROM usage_series WHERE source = ? AND metric = ?
       AND date = (SELECT MAX(date) FROM usage_series WHERE source = ? AND metric = ?)`,
    )
    .all(
      SCRYFALL_RANK.source,
      SCRYFALL_RANK.metric,
      SCRYFALL_RANK.source,
      SCRYFALL_RANK.metric,
    ) as Array<{
    oracle_id: string;
    value: number;
  }>;
  return new Map(rows.map((r) => [r.oracle_id, r.value]));
}

/**
 * Propone lotes de bulk. Cada unidad cae en un grupo (color, tipo, edición o «staples de Commander»);
 * dentro del grupo se ordena por precio y se parte en lotes del tamaño objetivo. Un resto de menos de
 * 5 unidades se suma al lote anterior del grupo; si no hay, queda sin lote.
 */
export function proposeLots(
  units: Array<
    LotUnit & { oracleId: string; colors: string[]; typeLine: string | null; setName: string }
  >,
  opts: { grouping: LotGrouping; lotSize: number; lotPctBp: number; ranks?: Map<string, number> },
): { lots: Lot[]; unlotted: number } {
  const groups = new Map<string, { label: string; flat: LotUnit[] }>();
  for (const u of units) {
    let key: [string, string] | null;
    if (opts.grouping === 'color') key = colorKey(u.colors);
    else if (opts.grouping === 'type') key = typeKey(u.typeLine);
    else if (opts.grouping === 'set') key = [u.setCode, u.setName];
    else {
      const rank = opts.ranks?.get(u.oracleId);
      key =
        rank !== undefined && rank <= COMMANDER_STAPLE_RANK
          ? ['staples', 'Staples de Commander']
          : null;
    }
    if (!key) continue;
    const g = groups.get(key[0]) ?? { label: key[1], flat: [] };
    const { oracleId: _o, colors: _c, typeLine: _t, setName: _s, ...unit } = u;
    for (let i = 0; i < u.quantity; i++) g.flat.push({ ...unit, quantity: 1 });
    groups.set(key[0], g);
  }
  const lots: Lot[] = [];
  let lotted = 0;
  const total = units.reduce((s, u) => s + u.quantity, 0);
  for (const [key, g] of [...groups.entries()].sort(
    (a, b) => b[1].flat.length - a[1].flat.length,
  )) {
    g.flat.sort((a, b) => (b.refCents ?? 0) - (a.refCents ?? 0) || a.name.localeCompare(b.name));
    const chunks: LotUnit[][] = [];
    for (let i = 0; i < g.flat.length; i += opts.lotSize)
      chunks.push(g.flat.slice(i, i + opts.lotSize));
    const last = chunks.at(-1);
    if (last && last.length < Math.min(5, opts.lotSize)) {
      chunks.pop();
      chunks.at(-1)?.push(...last);
    }
    chunks.forEach((chunk, i) => {
      const merged = new Map<string, LotUnit>();
      for (const u of chunk) {
        const m = merged.get(u.sig);
        if (m) m.quantity++;
        else merged.set(u.sig, { ...u });
      }
      const ref = chunk.reduce((s, u) => s + (u.refCents ?? 0), 0);
      lots.push({
        key: `${opts.grouping}:${key}:${i + 1}`,
        title: `${g.label}${chunks.length > 1 ? ` (${i + 1}/${chunks.length})` : ''} · ${chunk.length} cartas`,
        units: chunk.length,
        refTotalCents: ref,
        suggestedCents: Math.round((ref * opts.lotPctBp) / 10_000),
        items: [...merged.values()],
      });
      lotted += chunk.length;
    });
  }
  return { lots, unlotted: total - lotted };
}

export function sellableOverview(db: Db, opts: { grouping?: LotGrouping } = {}): SellableOverview {
  const settings = sellSettings(db);
  const grouping = opts.grouping ?? 'color';
  const copies = loadCopies(db);
  const choices = loadChoices(db);
  const change30 = change30Getter(db);
  const cardmarket = listPlatforms(db).find((p) => p.id === 'cardmarket') as Platform | undefined;

  const byOracle = new Map<string, Copy[]>();
  for (const c of copies) byOracle.set(c.oracleId, [...(byOracle.get(c.oracleId) ?? []), c]);

  const pending: PendingCard[] = [];
  const strong: StrongItem[] = [];
  const bulkUnits: Array<
    LotUnit & { oracleId: string; colors: string[]; typeLine: string | null; setName: string }
  > = [];
  const noSell: Array<{ oracleId: string; name: string }> = [];

  for (const [oracleId, group] of byOracle) {
    const name = group[0]?.name ?? '';
    const total = group.reduce((s, c) => s + c.units, 0);
    if (total < 2) continue;
    const maxRef = Math.max(...group.map((c) => c.refCents ?? 0));
    const isStrong = maxRef >= settings.strongMinCents;
    const choice = choices.get(oracleId);
    if (choice?.noSell) {
      noSell.push({ oracleId, name });
      continue;
    }
    const newCopies = choice ? group.some((c) => c.units > (choice.snapshot[c.sig] ?? 0)) : false;
    if (isStrong && (!choice || newCopies)) {
      pending.push({
        oracleId,
        name,
        totalUnits: total,
        maxRefCents: maxRef,
        reason: choice ? 'new_copies' : 'new',
        previousKept: choice?.kept ?? null,
        copies: group
          .map(({ reserved: _r, ...c }) => c)
          .sort((a, b) => (b.refCents ?? 0) - (a.refCents ?? 0)),
      });
      continue;
    }
    let kept: Record<string, number>;
    if (choice) kept = choice.kept;
    else {
      // Bulk sin elección: conservo una copia, la de menor valor.
      const cheapest = [...group].sort(
        (a, b) => (a.refCents ?? 0) - (b.refCents ?? 0) || a.sig.localeCompare(b.sig),
      )[0];
      kept = cheapest ? { [cheapest.sig]: 1 } : {};
    }
    for (const c of group) {
      const available = Math.max(0, c.units - (kept[c.sig] ?? 0) - c.reserved);
      if (available === 0) continue;
      if (c.refCents !== null && c.refCents >= settings.strongMinCents) {
        const suggested = suggestedPrice(c.refCents, settings.listDiscountBp);
        const ch = change30(c.cardId, c.finish);
        const { units: _u, reserved: _r, ...rest } = c;
        strong.push({
          ...rest,
          quantity: available,
          suggestedCents: suggested,
          netUnitCents: cardmarket ? netIncome(cardmarket, [suggested]).netCents : suggested,
          change30Bp: ch,
          hint: hintFor(ch),
        });
      } else {
        bulkUnits.push({
          sig: c.sig,
          cardId: c.cardId,
          name: c.name,
          setCode: c.setCode,
          finish: c.finish,
          language: c.language,
          condition: c.condition,
          quantity: available,
          refCents: c.refCents,
          oracleId,
          colors: c.colors,
          typeLine: c.typeLine,
          setName: c.setName,
        });
      }
    }
  }

  strong.sort((a, b) => (b.refCents ?? 0) - (a.refCents ?? 0));
  pending.sort((a, b) => b.maxRefCents - a.maxRefCents);
  const { lots, unlotted } = proposeLots(bulkUnits, {
    grouping,
    lotSize: settings.lotSize,
    lotPctBp: settings.lotPctBp,
    ranks: grouping === 'commander' ? latestRanks(db) : undefined,
  });
  const bulk = bulkUnits
    .map(({ oracleId: _o, colors: _c, typeLine: _t, setName: _s, ...u }) => u)
    .sort((a, b) => (b.refCents ?? 0) - (a.refCents ?? 0));
  const bulkRef = bulk.reduce((s, u) => s + (u.refCents ?? 0) * u.quantity, 0);
  const priceDate = (
    db.prepare('SELECT MAX(day) AS d FROM price_history').get() as { d: number | null }
  ).d;
  return {
    settings,
    pending,
    strong,
    strongTotals: {
      units: strong.reduce((s, i) => s + i.quantity, 0),
      refCents: strong.reduce((s, i) => s + (i.refCents ?? 0) * i.quantity, 0),
      netCents: strong.reduce((s, i) => s + i.netUnitCents * i.quantity, 0),
    },
    bulk,
    bulkTotals: {
      units: bulk.reduce((s, u) => s + u.quantity, 0),
      refCents: bulkRef,
      suggestedCents: Math.round((bulkRef * settings.lotPctBp) / 10_000),
    },
    lots,
    grouping,
    unlottedUnits: unlotted,
    noSell,
    priceDate:
      priceDate === null ? null : new Date(priceDate * 86_400_000).toISOString().slice(0, 10),
  };
}

// ---------------------------------------------------------------------------
// Elección de copias
// ---------------------------------------------------------------------------

export function saveChoice(
  db: Db,
  oracleId: string,
  input: { noSell?: boolean; kept?: Record<string, number> },
  now = new Date(),
): void {
  const copies = loadCopies(db).filter((c) => c.oracleId === oracleId);
  if (copies.length === 0) throw new SellableError('Esa carta no está en la colección.');
  const bySig = new Map(copies.map((c) => [c.sig, c]));
  const kept: Record<string, number> = {};
  for (const [sig, q] of Object.entries(input.kept ?? {})) {
    if (!Number.isInteger(q) || q < 0) throw new SellableError('Cantidad no válida.');
    const c = bySig.get(sig);
    if (!c) throw new SellableError('Esa copia no está en la colección.');
    if (q > c.units) throw new SellableError(`Solo tienes ${c.units} de esa copia.`);
    if (q > 0) kept[sig] = q;
  }
  const snapshot = Object.fromEntries(copies.map((c) => [c.sig, c.units]));
  db.prepare(
    `INSERT INTO keep_choices (oracle_id, no_sell, kept, snapshot, decided_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(oracle_id) DO UPDATE SET no_sell = excluded.no_sell, kept = excluded.kept,
       snapshot = excluded.snapshot, decided_at = excluded.decided_at`,
  ).run(
    oracleId,
    input.noSell ? 1 : 0,
    JSON.stringify(kept),
    JSON.stringify(snapshot),
    now.toISOString(),
  );
}

export function resetChoice(db: Db, oracleId: string): boolean {
  return db.prepare('DELETE FROM keep_choices WHERE oracle_id = ?').run(oracleId).changes > 0;
}

// ---------------------------------------------------------------------------
// Publicaciones y ventas
// ---------------------------------------------------------------------------

export interface ListingItemInput {
  cardId: string;
  finish: Finish;
  language: string;
  condition: string;
  quantity: number;
}

export function createListing(
  db: Db,
  input: {
    kind: 'single' | 'lot';
    title: string;
    platformId?: string | null;
    askCents?: number | null;
    items: ListingItemInput[];
  },
  now = new Date(),
): number {
  if (!input.items.length) throw new SellableError('La publicación no tiene cartas.');
  if (!input.title.trim()) throw new SellableError('Falta el título.');
  if (
    input.askCents !== undefined &&
    input.askCents !== null &&
    (!Number.isInteger(input.askCents) || input.askCents < 0)
  )
    throw new SellableError('Precio no válido.');
  if (input.platformId && !listPlatforms(db).some((p) => p.id === input.platformId))
    throw new SellableError('Plataforma desconocida.');
  const copies = new Map(loadCopies(db).map((c) => [c.sig, c]));
  const wanted = new Map<string, number>();
  for (const it of input.items) {
    if (!Number.isInteger(it.quantity) || it.quantity < 1)
      throw new SellableError('Cantidad no válida.');
    const sig = sigOf(it);
    wanted.set(sig, (wanted.get(sig) ?? 0) + it.quantity);
  }
  for (const [sig, q] of wanted) {
    const c = copies.get(sig);
    const free = c ? c.units - c.reserved : 0;
    if (q > free)
      throw new SellableError(
        `No tienes ${q} unidades libres de ${c?.name ?? 'esa copia'} (libres: ${free}).`,
      );
  }
  return db.transaction(() => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO sale_listings (kind, title, status, platform_id, ask_cents, created_at)
           VALUES (?, ?, 'listed', ?, ?, ?)`,
        )
        .run(
          input.kind,
          input.title.trim(),
          input.platformId ?? null,
          input.askCents ?? null,
          now.toISOString(),
        ).lastInsertRowid,
    );
    const ins = db.prepare(
      `INSERT INTO sale_listing_items (listing_id, card_id, finish, condition, language, quantity, ref_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [sig, q] of wanted) {
      const p = parseSig(sig);
      ins.run(
        id,
        p.cardId,
        p.finish,
        p.condition,
        p.language,
        q,
        copies.get(sig)?.refCents ?? null,
      );
    }
    return id;
  })();
}

/**
 * Registra la venta: resta las unidades de la colección (borra la fila si llega a 0) y guarda el precio
 * real y el neto. Requiere confirmación explícita porque modifica la colección.
 */
export function markSold(
  db: Db,
  id: number,
  input: { soldCents: number; confirm: boolean },
  now = new Date(),
): { removedUnits: number; netCents: number } {
  if (!input.confirm)
    throw new SellableError('Confirma la venta: se restarán las cartas de la colección.');
  if (!Number.isInteger(input.soldCents) || input.soldCents < 0)
    throw new SellableError('Precio no válido.');
  const listing = db.prepare('SELECT * FROM sale_listings WHERE id = ?').get(id) as
    | { status: string; kind: string; platform_id: string | null }
    | undefined;
  if (!listing) throw new SellableError('Publicación no encontrada.');
  if (listing.status !== 'listed') throw new SellableError('Esa publicación ya no está activa.');
  const items = db
    .prepare('SELECT * FROM sale_listing_items WHERE listing_id = ?')
    .all(id) as Array<{
    card_id: string;
    finish: string;
    condition: string;
    language: string;
    quantity: number;
  }>;
  const platform = listing.platform_id
    ? listPlatforms(db).find((p) => p.id === listing.platform_id)
    : undefined;
  const units = items.reduce((s, i) => s + i.quantity, 0);
  let net = input.soldCents;
  if (platform) {
    const parts =
      listing.kind === 'single'
        ? Array.from(
            { length: units },
            (_, k) => Math.floor(input.soldCents / units) + (k < input.soldCents % units ? 1 : 0),
          )
        : [input.soldCents];
    net = netIncome(platform, parts).netCents;
  }
  db.transaction(() => {
    const rows = db.prepare(
      `SELECT id, quantity FROM collection_items WHERE card_id = ? AND finish = ? AND condition = ? AND language = ?
       ORDER BY id`,
    );
    const upd = db.prepare('UPDATE collection_items SET quantity = ?, updated_at = ? WHERE id = ?');
    const del = db.prepare('DELETE FROM collection_items WHERE id = ?');
    for (const it of items) {
      let left = it.quantity;
      const found = rows.all(it.card_id, it.finish, it.condition, it.language) as Array<{
        id: number;
        quantity: number;
      }>;
      if (found.reduce((s, r) => s + r.quantity, 0) < left)
        throw new SellableError('La colección ya no tiene todas las cartas de esta publicación.');
      for (const r of found) {
        if (left === 0) break;
        const take = Math.min(left, r.quantity);
        if (take === r.quantity) del.run(r.id);
        else upd.run(r.quantity - take, now.toISOString(), r.id);
        left -= take;
      }
    }
    db.prepare(
      "UPDATE sale_listings SET status = 'sold', sold_cents = ?, net_cents = ?, sold_at = ? WHERE id = ?",
    ).run(input.soldCents, net, now.toISOString(), id);
  })();
  return { removedUnits: units, netCents: net };
}

export function cancelListing(db: Db, id: number): boolean {
  return (
    db
      .prepare("UPDATE sale_listings SET status = 'cancelled' WHERE id = ? AND status = 'listed'")
      .run(id).changes > 0
  );
}

export interface Listing {
  id: number;
  kind: 'single' | 'lot';
  title: string;
  status: 'listed' | 'sold' | 'cancelled';
  platformId: string | null;
  askCents: number | null;
  soldCents: number | null;
  netCents: number | null;
  createdAt: string;
  soldAt: string | null;
  units: number;
  refCents: number;
  items: Array<{
    cardId: string;
    name: string;
    setCode: string;
    finish: string;
    language: string;
    condition: string;
    quantity: number;
    refCents: number | null;
  }>;
}

export function listListings(db: Db, opts: { includeCancelled?: boolean } = {}): Listing[] {
  const rows = db
    .prepare(
      `SELECT * FROM sale_listings ${opts.includeCancelled ? '' : "WHERE status != 'cancelled'"}
       ORDER BY CASE status WHEN 'listed' THEN 0 ELSE 1 END, COALESCE(sold_at, created_at) DESC, id DESC`,
    )
    .all() as Array<{
    id: number;
    kind: 'single' | 'lot';
    title: string;
    status: Listing['status'];
    platform_id: string | null;
    ask_cents: number | null;
    sold_cents: number | null;
    net_cents: number | null;
    created_at: string;
    sold_at: string | null;
  }>;
  const itemsStmt = db.prepare(
    `SELECT i.*, c.name, c.set_code FROM sale_listing_items i JOIN cards c ON c.id = i.card_id
     WHERE i.listing_id = ? ORDER BY c.name`,
  );
  return rows.map((r) => {
    const items = (
      itemsStmt.all(r.id) as Array<{
        card_id: string;
        name: string;
        set_code: string;
        finish: string;
        language: string;
        condition: string;
        quantity: number;
        ref_cents: number | null;
      }>
    ).map((i) => ({
      cardId: i.card_id,
      name: i.name,
      setCode: i.set_code,
      finish: i.finish,
      language: i.language,
      condition: i.condition,
      quantity: i.quantity,
      refCents: i.ref_cents,
    }));
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      status: r.status,
      platformId: r.platform_id,
      askCents: r.ask_cents,
      soldCents: r.sold_cents,
      netCents: r.net_cents,
      createdAt: r.created_at,
      soldAt: r.sold_at,
      units: items.reduce((s, i) => s + i.quantity, 0),
      refCents: items.reduce((s, i) => s + (i.refCents ?? 0) * i.quantity, 0),
      items,
    };
  });
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const LANG: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  ja: 'Japanese',
  ko: 'Korean',
  ru: 'Russian',
  zhs: 'S-Chinese',
  zht: 'T-Chinese',
};

/** CSV de las ventas fuertes con los datos que pide Cardmarket al publicar (no es su plantilla oficial). */
export function strongCsv(items: StrongItem[]): string {
  const head = [
    'Name',
    'Expansion',
    'SetCode',
    'CollectorNumber',
    'CardmarketId',
    'Language',
    'Condition',
    'Foil',
    'Quantity',
    'Price(EUR)',
    'Reference(EUR)',
  ];
  const lines = items.map((i) =>
    [
      i.name,
      i.setName,
      i.setCode.toUpperCase(),
      i.collectorNumber,
      i.cardmarketId,
      LANG[i.language] ?? i.language,
      i.condition,
      i.finish === 'nonfoil' ? '' : 'X',
      i.quantity,
      (i.suggestedCents / 100).toFixed(2),
      i.refCents === null ? '' : (i.refCents / 100).toFixed(2),
    ]
      .map(csvCell)
      .join(','),
  );
  return `${[head.join(','), ...lines].join('\n')}\n`;
}
