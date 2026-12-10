// Convierte un objeto carta de Scryfall en una fila de la tabla cards.
// Referencia: https://scryfall.com/docs/api/cards

export interface ScryfallFace {
  name?: string;
  oracle_id?: string;
  type_line?: string;
  mana_cost?: string;
  image_uris?: Record<string, string>;
}

export interface ScryfallCard {
  object?: string;
  id: string;
  oracle_id?: string;
  name: string;
  printed_name?: string;
  lang: string;
  set: string;
  set_name: string;
  collector_number: string;
  rarity: string;
  layout: string;
  type_line?: string;
  mana_cost?: string;
  color_identity?: string[];
  finishes?: string[];
  legalities?: Record<string, string>;
  reserved?: boolean;
  released_at?: string;
  image_uris?: Record<string, string>;
  card_faces?: ScryfallFace[];
  cardmarket_id?: number;
  tcgplayer_id?: number;
  tcgplayer_etched_id?: number;
}

export interface CardRow {
  id: string;
  oracle_id: string;
  name: string;
  printed_name: string | null;
  lang: string;
  set_code: string;
  set_name: string;
  collector_number: string;
  rarity: string;
  layout: string;
  type_line: string | null;
  mana_cost: string | null;
  color_identity: string;
  finishes: string;
  legalities: string;
  reserved: number;
  released_at: string | null;
  image_uris: string | null;
  cardmarket_id: number | null;
  tcgplayer_id: number | null;
  updated_at: string;
}

export type CardKind = 'card' | 'token' | 'art_series' | 'other';

const TOKEN_LAYOUTS = new Set(['token', 'double_faced_token', 'emblem']);

export function cardKind(layout: string): CardKind {
  if (layout === 'art_series') return 'art_series';
  if (TOKEN_LAYOUTS.has(layout)) return 'token';
  if (layout === 'vanguard' || layout === 'scheme' || layout === 'planar') return 'other';
  return 'card';
}

/** Las cartas reversibles no tienen oracle_id propio: está en cada cara. */
function resolveOracleId(card: ScryfallCard): string | null {
  if (card.oracle_id) return card.oracle_id;
  return card.card_faces?.find((face) => face.oracle_id)?.oracle_id ?? null;
}

function resolveImages(card: ScryfallCard): string | null {
  if (card.image_uris) return JSON.stringify({ front: card.image_uris });
  const faces = card.card_faces?.map((face) => face.image_uris).filter(Boolean);
  if (faces && faces.length > 0) {
    return JSON.stringify({ front: faces[0], back: faces[1] ?? null });
  }
  return null;
}

function joinFaces(card: ScryfallCard, key: 'type_line' | 'mana_cost'): string | null {
  if (card[key]) return card[key] ?? null;
  const parts = card.card_faces?.map((face) => face[key]).filter((v): v is string => Boolean(v));
  return parts && parts.length > 0 ? parts.join(' // ') : null;
}

/** Devuelve null si la carta no se puede identificar (sin oracle_id). */
export function mapCard(card: ScryfallCard, now: string): CardRow | null {
  const oracleId = resolveOracleId(card);
  if (!oracleId || !card.id) return null;
  return {
    id: card.id,
    oracle_id: oracleId,
    name: card.name,
    printed_name: card.printed_name ?? null,
    lang: card.lang,
    set_code: card.set,
    set_name: card.set_name,
    collector_number: card.collector_number,
    rarity: card.rarity,
    layout: card.layout,
    type_line: joinFaces(card, 'type_line'),
    mana_cost: joinFaces(card, 'mana_cost'),
    color_identity: JSON.stringify(card.color_identity ?? []),
    finishes: JSON.stringify(card.finishes ?? []),
    legalities: JSON.stringify(card.legalities ?? {}),
    reserved: card.reserved ? 1 : 0,
    released_at: card.released_at ?? null,
    image_uris: resolveImages(card),
    cardmarket_id: card.cardmarket_id ?? null,
    tcgplayer_id: card.tcgplayer_id ?? card.tcgplayer_etched_id ?? null,
    updated_at: now,
  };
}
