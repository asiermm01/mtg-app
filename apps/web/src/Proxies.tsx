import { formatMoney } from '@mtg/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, type CardRecord, type NameMatch } from './api';
import { EmptyState, MetricCard, Skeleton } from './ui';

// Realidad › Proxies a comprar (R6, APP-11).

interface PlatformPrice {
  source: string;
  priceType: string;
  amountCents: number;
  currency: string;
  eurCents: number | null;
}

interface ProxyItem {
  id: number;
  oracleId: string;
  name: string;
  deckName: string | null;
  priority: 1 | 2 | 3;
  targetPriceCents: number | null;
  priceSet: string | null;
  cardmarketCents: number | null;
  platformAvgCents: number | null;
  distanceCents: number | null;
  savingCents: number | null;
  belowTarget: boolean;
  platforms: PlatformPrice[];
  ownedQty: number;
}

interface Totals {
  count: number;
  totalCurrentCents: number;
  totalTargetCents: number;
  unpriced: number;
  belowTarget: number;
}

interface DeckLine {
  line: number;
  quantity: number;
  name: string;
  oracleId: string | null;
  matchedName: string | null;
  ownedQty: number;
  alreadyListed: boolean;
}

const PRIORITY = { 1: 'Alta', 2: 'Media', 3: 'Baja' } as const;

function money(c: number | null): string {
  return c === null ? '—' : formatMoney(c);
}

function toCents(v: string): number | null {
  const n = Number(v.replace(',', '.'));
  return v.trim() === '' || !Number.isFinite(n) ? null : Math.round(n * 100);
}

async function send<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

function AddProxy({ onAdded }: { onAdded: () => void }) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<NameMatch | null>(null);
  const [results, setResults] = useState<NameMatch[]>([]);
  const [printings, setPrintings] = useState<CardRecord[]>([]);
  const [preferred, setPreferred] = useState('');
  const [deck, setDeck] = useState('');
  const [priority, setPriority] = useState<1 | 2 | 3>(2);
  const [target, setTarget] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (query.trim().length < 2 || query === picked?.name) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .search(query)
        .then((r) => setResults(r.results.filter((x) => x.kind === 'card')))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query, picked]);

  const pick = async (m: NameMatch) => {
    setPicked(m);
    setQuery(m.name);
    setResults([]);
    setPrintings((await api.printings(m.oracleId)).printings);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!picked) return;
    try {
      await send('POST', '/api/proxies', {
        oracleId: picked.oracleId,
        deckName: deck,
        priority,
        targetPriceCents: toCents(target),
        preferredCardId: preferred || null,
      });
      setMessage(`Añadida: ${picked.name}.`);
      setPicked(null);
      setQuery('');
      setTarget('');
      setPreferred('');
      setPrintings([]);
      onAdded();
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  return (
    <form className="add-card" onSubmit={submit}>
      <h2>Añadir carta</h2>
      <div className="form-grid">
        <label className="field wide">
          Nombre
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Escribe al menos 2 letras"
          />
        </label>
        {results.length > 0 && (
          <ul className="results wide">
            {results.map((r) => (
              <li key={r.oracleId}>
                <button type="button" className="result" onClick={() => pick(r)}>
                  {r.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {picked && (
          <>
            <label className="field wide">
              Edición preferida
              <select value={preferred} onChange={(e) => setPreferred(e.target.value)}>
                <option value="">Cualquiera (la más barata)</option>
                {printings.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.setName} ({p.setCode.toUpperCase()}) · nº {p.collectorNumber}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Mazo
              <input value={deck} onChange={(e) => setDeck(e.target.value)} />
            </label>
            <label className="field">
              Prioridad
              <select
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value) as 1 | 2 | 3)}
              >
                <option value={1}>Alta</option>
                <option value={2}>Media</option>
                <option value={3}>Baja</option>
              </select>
            </label>
            <label className="field">
              Precio objetivo (€)
              <input
                inputMode="decimal"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            </label>
            <div className="field">
              <button type="submit">Añadir a la lista</button>
            </div>
          </>
        )}
      </div>
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
    </form>
  );
}

function ImportDeck({ onImported }: { onImported: () => void }) {
  const [text, setText] = useState('');
  const [deck, setDeck] = useState('');
  const [lines, setLines] = useState<DeckLine[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const preview = async () => {
    setMessage(null);
    setLines(
      (await send<{ lines: DeckLine[] }>('POST', '/api/proxies/import/preview', { text })).lines,
    );
  };

  const commit = async () => {
    const r = await send<{
      added: number;
      skippedOwned: number;
      skippedListed: number;
      notFound: number;
    }>('POST', '/api/proxies/import', { text, deckName: deck });
    setMessage(
      `Añadidas ${r.added}. Ya las tenías: ${r.skippedOwned}. Ya estaban en la lista: ${r.skippedListed}. No encontradas: ${r.notFound}.`,
    );
    setLines(null);
    setText('');
    onImported();
  };

  const toAdd =
    lines?.filter((l) => l.oracleId && l.ownedQty === 0 && !l.alreadyListed).length ?? 0;

  return (
    <details className="panel import-deck">
      <summary>Importar una lista de mazo</summary>
      <p className="muted">
        Pega la lista en texto, una carta por línea («1 Nombre de carta»). Se añaden solo las que no
        tienes en la colección.
      </p>
      <label className="field">
        Nombre del mazo
        <input value={deck} onChange={(e) => setDeck(e.target.value)} />
      </label>
      <label className="field">
        Lista
        <textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="actions">
        <button type="button" className="ghost" onClick={preview} disabled={!text.trim()}>
          Ver qué se añadiría
        </button>
        {lines && (
          <button type="button" onClick={commit} disabled={toAdd === 0}>
            Añadir {toAdd} {toAdd === 1 ? 'carta' : 'cartas'}
          </button>
        )}
      </div>
      {lines && (
        <ul className="deck-preview">
          {lines.map((l) => (
            <li key={l.line}>
              {l.quantity} {l.name} ·{' '}
              {!l.oracleId ? (
                <span className="down-text">no encontrada</span>
              ) : l.ownedQty > 0 ? (
                <span className="up-text">ya la tienes ({l.ownedQty})</span>
              ) : l.alreadyListed ? (
                <span className="muted">ya está en la lista</span>
              ) : (
                <span>se añadirá{l.matchedName !== l.name ? ` como «${l.matchedName}»` : ''}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
    </details>
  );
}

export function Proxies() {
  const [data, setData] = useState<{ items: ProxyItem[]; totals: Totals } | null>(null);
  const [sort, setSort] = useState('priority');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    send<{ items: ProxyItem[]; totals: Totals }>('GET', `/api/proxies?sort=${sort}`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [sort]);

  useEffect(() => {
    load();
  }, [load]);

  const act = (p: Promise<unknown>) =>
    p.then(load).catch((e: Error) => {
      setError(e.message);
    });

  const purchased = (p: ProxyItem) => {
    const answer = window.prompt(
      `Precio que has pagado por ${p.name} (€). Se añadirá a la colección en edición ${p.priceSet?.toUpperCase() ?? 'por defecto'}. Déjalo vacío si no quieres guardarlo.`,
      p.cardmarketCents !== null ? (p.cardmarketCents / 100).toFixed(2).replace('.', ',') : '',
    );
    if (answer === null) return;
    act(send('POST', `/api/proxies/${p.id}/purchased`, { purchasePriceCents: toCents(answer) }));
  };

  const remove = (p: ProxyItem) => {
    if (window.confirm(`¿Quitar ${p.name} de la lista?`))
      act(send('DELETE', `/api/proxies/${p.id}?confirm=true`));
  };

  return (
    <div className="proxies">
      {data && (
        <div className="metrics">
          <MetricCard label="Cartas en la lista" value={String(data.totals.count)} />
          <MetricCard
            label="Coste actual"
            value={money(data.totals.totalCurrentCents)}
            hint={
              data.totals.unpriced ? `${data.totals.unpriced} sin precio` : 'Cardmarket o media'
            }
          />
          <MetricCard label="Coste a precio objetivo" value={money(data.totals.totalTargetCents)} />
          <MetricCard
            label="Por debajo del objetivo"
            value={String(data.totals.belowTarget)}
            hint="buen momento para comprar"
          />
        </div>
      )}

      <AddProxy onAdded={load} />
      <ImportDeck onImported={load} />

      <section className="panel" aria-label="Lista">
        <div className="view-switch">
          <label className="field">
            Ordenar por
            <select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="priority">Prioridad</option>
              <option value="saving">Ahorro frente al objetivo</option>
              <option value="price">Precio</option>
              <option value="name">Nombre</option>
            </select>
          </label>
        </div>
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
        {!data && !error && <Skeleton lines={4} />}
        {data && data.items.length === 0 && (
          <EmptyState title="La lista está vacía">
            Añade cartas que juegas con proxy o importa una lista de mazo.
          </EmptyState>
        )}
        {data && data.items.length > 0 && (
          <div className="table-scroll">
            <table className="changes">
              <thead>
                <tr>
                  <th scope="col">Carta</th>
                  <th scope="col">Prioridad</th>
                  <th scope="col">Objetivo (€)</th>
                  <th scope="col" className="num">
                    Cardmarket
                  </th>
                  <th scope="col" className="num">
                    Media
                  </th>
                  <th scope="col" className="num">
                    Distancia
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => (
                  <tr key={p.id} className={p.belowTarget ? 'highlighted' : undefined}>
                    <td>
                      <strong>{p.name}</strong>
                      <span className="muted">
                        {p.deckName ? ` · ${p.deckName}` : ''}
                        {p.priceSet ? ` · ${p.priceSet.toUpperCase()}` : ''}
                        {p.ownedQty > 0 ? ` · tienes ${p.ownedQty}` : ''}
                      </span>
                      {p.platforms.length > 0 && (
                        <details>
                          <summary>Precio en cada plataforma</summary>
                          <ul className="platforms">
                            {p.platforms.map((s) => (
                              <li key={`${s.source}-${s.priceType}`}>
                                {s.source}:{' '}
                                {formatMoney(s.amountCents, s.currency === 'USD' ? 'USD' : 'EUR')}
                                {s.currency === 'USD' && s.eurCents !== null
                                  ? ` (${formatMoney(s.eurCents)})`
                                  : ''}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </td>
                    <td>
                      <select
                        aria-label={`Prioridad de ${p.name}`}
                        value={p.priority}
                        onChange={(e) =>
                          act(
                            send('PATCH', `/api/proxies/${p.id}`, {
                              priority: Number(e.target.value),
                            }),
                          )
                        }
                      >
                        {([1, 2, 3] as const).map((n) => (
                          <option key={n} value={n}>
                            {PRIORITY[n]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        className="qty target"
                        inputMode="decimal"
                        aria-label={`Precio objetivo de ${p.name}`}
                        defaultValue={
                          p.targetPriceCents === null
                            ? ''
                            : (p.targetPriceCents / 100).toFixed(2).replace('.', ',')
                        }
                        onBlur={(e) => {
                          const v = toCents(e.target.value);
                          if (v !== p.targetPriceCents)
                            act(send('PATCH', `/api/proxies/${p.id}`, { targetPriceCents: v }));
                        }}
                      />
                    </td>
                    <td className="num">{money(p.cardmarketCents)}</td>
                    <td className="num">{money(p.platformAvgCents)}</td>
                    <td className={`num ${p.belowTarget ? 'up' : ''}`}>
                      {p.distanceCents === null
                        ? '—'
                        : p.belowTarget
                          ? `${formatMoney(-p.distanceCents)} por debajo`
                          : `${formatMoney(p.distanceCents)} por encima`}
                    </td>
                    <td className="row-actions">
                      <button type="button" className="ghost" onClick={() => purchased(p)}>
                        Comprada<span className="visually-hidden"> {p.name}</span>
                      </button>
                      <button type="button" className="ghost" onClick={() => remove(p)}>
                        Quitar<span className="visually-hidden"> {p.name}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
