import { formatMoney } from '@mtg/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, type CardRecord, type NameMatch } from './api';
import { EmptyState, MetricCard, Skeleton } from './ui';

// Ficción › Simulaciones (F1, APP-14).

interface Evaluation {
  horizonWeeks: number;
  marketPriceCents: number;
  netResultCents: number;
  controlNetResultCents: number | null;
}

interface Trade {
  id: number;
  createdAt: string;
  side: 'buy' | 'sell';
  name: string;
  setCode: string;
  finish: string;
  condition: string;
  quantity: number;
  priceCents: number;
  platformName: string;
  strategy: string | null;
  reason: string;
  controlName: string | null;
  controlPriceCents: number | null;
  currentPriceCents: number | null;
  evaluations: Evaluation[];
  notes: Array<{ createdAt: string; text: string }>;
}

interface Dashboard {
  trades: number;
  evaluated: number;
  netCents: number;
  hitRate: number | null;
  beatControlRate: number | null;
  byStrategy: Array<{ strategy: string; trades: number; netCents: number; hitRate: number | null }>;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

const post = <T,>(url: string, body: unknown) =>
  json<T>(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

function signed(c: number): string {
  return `${c >= 0 ? '+' : '−'}${formatMoney(Math.abs(c))}`;
}

function rate(r: number | null): string {
  return r === null ? '—' : `${Math.round(r * 100)} %`;
}

function NewTrade({
  platforms,
  onSaved,
}: {
  platforms: Array<{ id: string; name: string }>;
  onSaved: () => void;
}) {
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState('');
  const [results, setResults] = useState<NameMatch[]>([]);
  const [printings, setPrintings] = useState<CardRecord[]>([]);
  const [cardId, setCardId] = useState('');
  const [finish, setFinish] = useState('nonfoil');
  const [condition, setCondition] = useState('NM');
  const [qty, setQty] = useState(1);
  const [price, setPrice] = useState('');
  const [platformId, setPlatformId] = useState('cardmarket');
  const [strategy, setStrategy] = useState('');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  // Idea traída desde el chat (APP-17): rellena el motivo.
  useEffect(() => {
    try {
      const raw = localStorage.getItem('mtg-sim-prefill');
      if (!raw) return;
      localStorage.removeItem('mtg-sim-prefill');
      const { reason: r } = JSON.parse(raw) as { reason?: string };
      if (r) {
        setReason(r);
        setMessage('Motivo traído desde el chat: elige la carta y completa los datos.');
      }
    } catch {
      // Sin almacenamiento disponible.
    }
  }, []);

  useEffect(() => {
    if (query.trim().length < 2 || query === picked) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .search(query)
        .then((r) => setResults(r.results))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query, picked]);

  const pick = async (m: NameMatch) => {
    setPicked(m.name);
    setQuery(m.name);
    setResults([]);
    const r = await api.printings(m.oracleId);
    setPrintings(r.printings);
    setCardId(r.printings[0]?.id ?? '');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const cents = Math.round(Number(price.replace(',', '.')) * 100);
    if (
      !window.confirm(
        'Una vez registrada, la operación no se puede editar ni borrar (solo anotar). ¿Registrar?',
      )
    )
      return;
    try {
      await post('/api/simulations', {
        side,
        cardId,
        finish,
        condition,
        quantity: qty,
        priceCents: cents,
        platformId,
        strategy,
        reason,
      });
      setMessage('Registrada. Se evaluará a las 2, 6 y 12 semanas con precios reales.');
      setQuery('');
      setPicked('');
      setPrintings([]);
      setPrice('');
      setReason('');
      onSaved();
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  const finishes = printings.find((p) => p.id === cardId)?.finishes ?? ['nonfoil'];

  return (
    <form className="add-card" onSubmit={submit}>
      <h2>Nueva operación imaginaria</h2>
      <div className="form-grid">
        <fieldset className="field segmented">
          <legend>Tipo</legend>
          <label className="chip">
            <input
              type="radio"
              name="side"
              checked={side === 'buy'}
              onChange={() => setSide('buy')}
            />
            Compra
          </label>
          <label className="chip">
            <input
              type="radio"
              name="side"
              checked={side === 'sell'}
              onChange={() => setSide('sell')}
            />
            Venta
          </label>
        </fieldset>
        <label className="field wide">
          Carta
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nombre de la carta"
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
        {printings.length > 0 && (
          <>
            <label className="field wide">
              Edición
              <select value={cardId} onChange={(e) => setCardId(e.target.value)}>
                {printings.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.setName} ({p.setCode.toUpperCase()}) · nº {p.collectorNumber}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Acabado
              <select value={finish} onChange={(e) => setFinish(e.target.value)}>
                {finishes.map((f) => (
                  <option key={f} value={f}>
                    {f === 'nonfoil' ? 'Normal' : f === 'foil' ? 'Foil' : 'Etched'}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Estado
              <select value={condition} onChange={(e) => setCondition(e.target.value)}>
                {['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="field">
              Cantidad
              <input
                type="number"
                min={1}
                value={qty}
                onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
              />
            </label>
            <label className="field">
              Precio por unidad (€)
              <input
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                required
              />
            </label>
            <label className="field">
              Plataforma
              <select value={platformId} onChange={(e) => setPlatformId(e.target.value)}>
                {platforms.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Estrategia
              <input
                value={strategy}
                onChange={(e) => setStrategy(e.target.value)}
                placeholder="p. ej. Reimpresiones"
              />
            </label>
            <label className="field wide">
              Motivo
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                required
                placeholder="Por qué crees que sale bien"
              />
            </label>
            <div className="field">
              <button type="submit">Registrar</button>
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

export function Simulations() {
  const [data, setData] = useState<{ trades: Trade[]; dashboard: Dashboard } | null>(null);
  const [platforms, setPlatforms] = useState<Array<{ id: string; name: string }>>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    json<{ trades: Trade[]; dashboard: Dashboard }>('/api/simulations')
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    load();
    json<{ platforms: Array<{ id: string; name: string }> }>('/api/platforms')
      .then((r) => setPlatforms(r.platforms))
      .catch(() => setPlatforms([]));
  }, [load]);

  const note = async (t: Trade) => {
    const text = window.prompt(`Nota para la operación de ${t.name}:`);
    if (!text) return;
    await post(`/api/simulations/${t.id}/notes`, { text }).catch((e: Error) => setError(e.message));
    load();
  };

  const d = data?.dashboard;

  return (
    <div className="simulations">
      {d && (
        <div className="metrics">
          <MetricCard
            label="Rentabilidad neta"
            value={d.evaluated ? signed(d.netCents) : '—'}
            hint={`${d.evaluated} de ${d.trades} evaluadas`}
          />
          <MetricCard
            label="Acierto"
            value={rate(d.hitRate)}
            hint="operaciones con resultado positivo"
          />
          <MetricCard
            label="Mejor que la carta de control"
            value={rate(d.beatControlRate)}
            hint="mismo dinero en una carta al azar"
          />
        </div>
      )}
      {d && d.byStrategy.length > 0 && (
        <section className="panel" aria-label="Por estrategia">
          <h2>Por estrategia</h2>
          <table className="changes">
            <thead>
              <tr>
                <th scope="col">Estrategia</th>
                <th scope="col" className="num">
                  Operaciones
                </th>
                <th scope="col" className="num">
                  Neto
                </th>
                <th scope="col" className="num">
                  Acierto
                </th>
              </tr>
            </thead>
            <tbody>
              {d.byStrategy.map((s) => (
                <tr key={s.strategy}>
                  <td>{s.strategy}</td>
                  <td className="num">{s.trades}</td>
                  <td className={`num ${s.netCents < 0 ? 'down' : 'up'}`}>{signed(s.netCents)}</td>
                  <td className="num">{rate(s.hitRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <NewTrade platforms={platforms} onSaved={load} />

      <section className="panel" aria-label="Operaciones">
        <h2>Operaciones</h2>
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
        {!data && !error && <Skeleton lines={4} />}
        {data && data.trades.length === 0 && (
          <EmptyState title="Aún no hay operaciones">
            Registra compras o ventas imaginarias para medir si tus ideas funcionan sin arriesgar
            dinero.
          </EmptyState>
        )}
        {data && data.trades.length > 0 && (
          <ul className="trade-list">
            {data.trades.map((t) => (
              <li key={t.id} className="trade">
                <div className="fav-head">
                  <h3>
                    {t.side === 'buy' ? 'Compra' : 'Venta'} · {t.quantity} × {t.name}{' '}
                    <span className="muted">
                      {t.setCode.toUpperCase()} · {t.condition} · {formatMoney(t.priceCents)}/u. en{' '}
                      {t.platformName}
                    </span>
                  </h3>
                  <button type="button" className="ghost small" onClick={() => note(t)}>
                    Anotar
                  </button>
                </div>
                <p className="muted">
                  {new Date(t.createdAt).toLocaleDateString('es-ES')}
                  {t.strategy ? ` · ${t.strategy}` : ''} · {t.reason}
                  {t.currentPriceCents !== null
                    ? ` · precio actual ${formatMoney(t.currentPriceCents)}`
                    : ''}
                </p>
                <p className="hint">
                  Control:{' '}
                  {t.controlName
                    ? `${t.controlName} (${formatMoney(t.controlPriceCents ?? 0)})`
                    : 'ninguna carta con precio en ese rango'}
                </p>
                <div className="horizons">
                  {[2, 6, 12].map((h) => {
                    const e = t.evaluations.find((x) => x.horizonWeeks === h);
                    return (
                      <div key={h} className="horizon">
                        <span className="label">{h} semanas</span>
                        {e ? (
                          <>
                            <strong className={e.netResultCents < 0 ? 'down-text' : 'up-text'}>
                              {signed(e.netResultCents)}
                            </strong>
                            <span className="hint">
                              a {formatMoney(e.marketPriceCents)}
                              {e.controlNetResultCents !== null
                                ? ` · control ${signed(e.controlNetResultCents)}`
                                : ''}
                            </span>
                          </>
                        ) : (
                          <span className="muted">pendiente</span>
                        )}
                      </div>
                    );
                  })}
                </div>
                {t.notes.length > 0 && (
                  <ul className="alert-list">
                    {t.notes.map((n) => (
                      <li key={n.createdAt}>
                        {new Date(n.createdAt).toLocaleDateString('es-ES')}: {n.text}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
