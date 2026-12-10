import { HealthResponse } from '@mtg/shared';

/** Consulta el estado del servidor y valida la respuesta con el contrato compartido. */
export async function fetchHealth(fetchImpl: typeof fetch = fetch): Promise<HealthResponse> {
  const res = await fetchImpl('/api/health');
  if (!res.ok) {
    throw new Error(`El servidor respondió ${res.status}`);
  }
  return HealthResponse.parse(await res.json());
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`El servidor respondió ${res.status}`);
  return (await res.json()) as T;
}

async function post(url: string): Promise<void> {
  const res = await fetch(url, { method: 'POST' });
  if (!res.ok && res.status !== 409) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `El servidor respondió ${res.status}`);
  }
}

export interface CatalogStatus {
  running: boolean;
  last: { at: string; status: string; message?: string } | null;
  cards: number;
  importedAt: string | null;
}

export interface PriceStatus {
  running: boolean;
  lastError: { at: string; message: string } | null;
  asOfDate: string | null;
  importedAt: string | null;
  lastReport: { warnings?: string[]; day?: { kept: number; dropped: number } } | null;
  history: { rows: number; days: number; from: string | null; to: string | null };
}

export interface NameMatch {
  oracleId: string;
  name: string;
  kind: string;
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
  finishes?: string[];
  imageUris: { front?: Record<string, string>; back?: Record<string, string> | null } | null;
  releasedAt: string | null;
}

export interface FinishPrices {
  finish: 'nonfoil' | 'foil' | 'etched';
  cardmarketCents: number | null;
  platformAvgCents: number | null;
  sources: Array<{
    sourceId: string;
    sourceName: string;
    priceType: string;
    date: string;
    amountCents: number;
    currency: string;
    eurCents: number | null;
  }>;
  history: Array<{ date: string; cardmarketCents: number | null; platformAvgCents: number | null }>;
}

export const api = {
  catalogStatus: () => getJson<CatalogStatus>('/api/catalog/status'),
  priceStatus: () => getJson<PriceStatus>('/api/prices/status'),
  syncCatalog: () => post('/api/catalog/sync'),
  syncPrices: (backfill: boolean) => post(`/api/prices/sync${backfill ? '?backfill=true' : ''}`),
  search: (q: string) =>
    getJson<{ results: NameMatch[] }>(`/api/cards/search?q=${encodeURIComponent(q)}&limit=8`),
  printings: (oracleId: string) =>
    getJson<{ printings: CardRecord[] }>(
      `/api/cards/oracle/${encodeURIComponent(oracleId)}/printings`,
    ),
  prices: (cardId: string) =>
    getJson<{ finishes: FinishPrices[] }>(`/api/cards/${encodeURIComponent(cardId)}/prices`),
};

export interface CollectionItem {
  id: number;
  cardId: string;
  name: string;
  setCode: string;
  setName: string;
  collectorNumber: string;
  rarity: string;
  colorIdentity: string[];
  imageSmall: string | null;
  quantity: number;
  finish: 'nonfoil' | 'foil' | 'etched';
  condition: string;
  language: string;
  purchasePriceCents: number | null;
  cardmarketCents: number | null;
  platformAvgCents: number | null;
  priceDate: string | null;
  gainCardmarketCents: number | null;
}

export interface CollectionTotals {
  cards: number;
  entries: number;
  valueCardmarketCents: number;
  valueAverageCents: number;
  unpricedCards: number;
  costCents: number;
  gainCardmarketCents: number | null;
  gainAverageCents: number | null;
}

export interface CollectionResponse {
  items: CollectionItem[];
  totals: CollectionTotals;
  all: CollectionTotals;
}

export interface NewCollectionItem {
  cardId: string;
  quantity: number;
  finish: CollectionItem['finish'];
  condition: string;
  language: string;
  purchasePriceCents: number | null;
}

async function send(method: string, url: string, body?: unknown): Promise<void> {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  }
}

export const collectionApi = {
  list: (params: Record<string, string>) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '')).toString();
    return getJson<CollectionResponse>(`/api/collection${qs ? `?${qs}` : ''}`);
  },
  add: (item: NewCollectionItem) => send('POST', '/api/collection', item),
  update: (id: number, patch: Partial<NewCollectionItem>) =>
    send('PATCH', `/api/collection/${id}`, patch),
  remove: (id: number) => send('DELETE', `/api/collection/${id}?confirm=true`),
};
