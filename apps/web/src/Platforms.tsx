import { formatMoney } from '@mtg/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, type CardRecord, type NameMatch } from './api';
import { EmptyState, Skeleton } from './ui';

// Ficción › Comparador de plataformas (F3, APP-16).

interface Platform {
  id: string;
  name: string;
  currency: string;
  commissionBp: number;
  commissionCapCents: number | null;
  fixedFeeCents: number;
  paymentFeeBp: number;
  paymentFixedCents: number;
  shippingCents: number;
  taxBp: number;
  usableFromSpain: boolean;
  priceFactorBp: number;
  notes: string | null;
  sourceUrl: string | null;
  verifiedAt: string | null;
  stale: boolean;
}

interface Net {
  grossCents: number;
  netCents: number;
}

interface Comparison {
  listId: number;
  name: string;
  platforms: Platform[];
  cards: Array<{
    cardId: string;
    finish: string;
    quantity: number;
    name: string;
    setCode: string;
    perPlatform: Array<{ platformId: string; unitCents: number | null; net: Net | null }>;
    bestPlatformId: string | null;
  }>;
  totals: Array<{ platformId: string; net: Net; missing: number }>;
  bestPlatformId: string | null;
  staleWarning: string[];
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

const send = <T,>(method: string, url: string, body?: unknown) =>
  json<T>(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

function money(c: number | null | undefined): string {
  return c === null || c === undefined ? '—' : formatMoney(c);
}

/** Campo numérico editable: muestra en € o % y guarda en céntimos o puntos básicos. */
function FeeInput({
  label,
  value,
  unit,
  nullable,
  onSave,
}: {
  label: string;
  value: number | null;
  unit: '€' | '%';
  nullable?: boolean;
  onSave: (v: number | null) => void;
}) {
  const shown = value === null ? '' : (value / 100).toFixed(2).replace('.', ',');
  return (
    <label className="field fee">
      {label} ({unit})
      <input
        inputMode="decimal"
        defaultValue={shown}
        onBlur={(e) => {
          const raw = e.target.value.trim();
          if (raw === shown) return;
          if (raw === '' && nullable) return onSave(null);
          const n = Number(raw.replace(',', '.'));
          if (Number.isFinite(n) && n >= 0) onSave(Math.round(n * 100));
        }}
      />
    </label>
  );
}

function FeeTable({ platforms, onChanged }: { platforms: Platform[]; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const save = (id: string, patch: Record<string, unknown>) =>
    send('PATCH', `/api/platforms/${id}`, patch)
      .then(onChanged)
      .catch((e: Error) => setError(e.message));
  return (
    <details className="panel fees">
      <summary>Tarifas de cada plataforma</summary>
      <p className="muted">
        Tarifas para un vendedor particular en España. Verifícalas en la fuente y actualiza la
        fecha: se avisa cuando una lleva más de 90 días sin revisar.
      </p>
      {error && <p className="message error">{error}</p>}
      {platforms.map((p) => (
        <fieldset key={p.id} className="fee-row">
          <legend>
            {p.name}
            {!p.usableFromSpain && <span className="tag"> no práctica desde España</span>}
            {p.stale && (
              <span className="tag down-text"> sin verificar desde hace más de 90 días</span>
            )}
          </legend>
          <div className="form-grid">
            <FeeInput
              label="Comisión"
              unit="%"
              value={p.commissionBp}
              onSave={(v) => save(p.id, { commissionBp: v })}
            />
            <FeeInput
              label="Tope por artículo"
              unit="€"
              nullable
              value={p.commissionCapCents}
              onSave={(v) => save(p.id, { commissionCapCents: v })}
            />
            <FeeInput
              label="Tarifa fija por pedido"
              unit="€"
              value={p.fixedFeeCents}
              onSave={(v) => save(p.id, { fixedFeeCents: v })}
            />
            <FeeInput
              label="Cobro del pago"
              unit="%"
              value={p.paymentFeeBp}
              onSave={(v) => save(p.id, { paymentFeeBp: v })}
            />
            <FeeInput
              label="Cobro fijo"
              unit="€"
              value={p.paymentFixedCents}
              onSave={(v) => save(p.id, { paymentFixedCents: v })}
            />
            <FeeInput
              label="Envío que pagas"
              unit="€"
              value={p.shippingCents}
              onSave={(v) => save(p.id, { shippingCents: v })}
            />
            <FeeInput
              label="Impuestos"
              unit="%"
              value={p.taxBp}
              onSave={(v) => save(p.id, { taxBp: v })}
            />
            <FeeInput
              label="Precio que esperas cobrar"
              unit="%"
              value={p.priceFactorBp}
              onSave={(v) => save(p.id, { priceFactorBp: v })}
            />
            <label className="field fee">
              Verificada el
              <input
                type="date"
                defaultValue={p.verifiedAt ?? ''}
                onBlur={(e) => e.target.value && save(p.id, { verifiedAt: e.target.value })}
              />
            </label>
            <label className="chip">
              <input
                type="checkbox"
                checked={p.usableFromSpain}
                onChange={(e) => save(p.id, { usableFromSpain: e.target.checked })}
              />
              Práctica desde España
            </label>
          </div>
          {p.notes && <p className="hint">{p.notes}</p>}
          {p.sourceUrl && (
            <p className="hint">
              Fuente:{' '}
              <a href={p.sourceUrl} target="_blank" rel="noreferrer">
                {p.sourceUrl}
              </a>
            </p>
          )}
        </fieldset>
      ))}
    </details>
  );
}

function AddToList({ listId, onAdded }: { listId: number; onAdded: () => void }) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState('');
  const [results, setResults] = useState<NameMatch[]>([]);
  const [printings, setPrintings] = useState<CardRecord[]>([]);
  const [cardId, setCardId] = useState('');
  const [finish, setFinish] = useState('nonfoil');
  const [qty, setQty] = useState(1);
  const [error, setError] = useState<string | null>(null);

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
    try {
      await send('PUT', `/api/trade-lists/${listId}/items`, { cardId, finish, quantity: qty });
      setQuery('');
      setPicked('');
      setPrintings([]);
      setQty(1);
      onAdded();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const finishes = printings.find((p) => p.id === cardId)?.finishes ?? ['nonfoil'];

  return (
    <form className="form-grid add-to-list" onSubmit={submit}>
      <label className="field wide">
        Añadir carta a la lista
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
            Cantidad
            <input
              type="number"
              min={1}
              value={qty}
              onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
            />
          </label>
          <div className="field">
            <button type="submit">Añadir</button>
          </div>
        </>
      )}
      {error && <p className="message error wide">{error}</p>}
    </form>
  );
}

export function Platforms() {
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const [lists, setLists] = useState<Array<{ id: number; name: string; items: number }> | null>(
    null,
  );
  const [selected, setSelected] = useState<number | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const loadBase = useCallback(async () => {
    try {
      const [p, l] = await Promise.all([
        json<{ platforms: Platform[] }>('/api/platforms'),
        json<{ lists: Array<{ id: number; name: string; items: number }> }>('/api/trade-lists'),
      ]);
      setPlatforms(p.platforms);
      setLists(l.lists);
      setSelected((s) => s ?? l.lists[0]?.id ?? null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const loadComparison = useCallback(() => {
    if (selected === null) return;
    json<Comparison>(`/api/trade-lists/${selected}/compare${showAll ? '?all=true' : ''}`)
      .then(setComparison)
      .catch((e: Error) => setError(e.message));
  }, [selected, showAll]);

  useEffect(() => {
    loadBase();
  }, [loadBase]);
  useEffect(() => {
    loadComparison();
  }, [loadComparison]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const r = await send<{ id: number }>('POST', '/api/trade-lists', { name: newName });
    setNewName('');
    setSelected(r.id);
    await loadBase();
  };

  const removeList = async () => {
    if (selected === null || !window.confirm('¿Borrar esta lista?')) return;
    await send('DELETE', `/api/trade-lists/${selected}?confirm=true`);
    setSelected(null);
    setComparison(null);
    await loadBase();
  };

  const removeItem = (cardId: string, finish: string) =>
    send('PUT', `/api/trade-lists/${selected}/items`, { cardId, finish, quantity: 0 }).then(
      loadComparison,
    );

  const name = (id: string) => comparison?.platforms.find((p) => p.id === id)?.name ?? id;

  return (
    <div className="platforms-view">
      <section className="panel" aria-label="Listas">
        <div className="actions">
          <label className="field">
            Lista
            <select
              value={selected ?? ''}
              onChange={(e) => setSelected(Number(e.target.value))}
              disabled={!lists?.length}
            >
              {!lists?.length && <option value="">Aún no hay listas</option>}
              {(lists ?? []).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.items} cartas)
                </option>
              ))}
            </select>
          </label>
          {selected !== null && (
            <button type="button" className="ghost" onClick={removeList}>
              Borrar lista
            </button>
          )}
          <form className="actions" onSubmit={create}>
            <label className="field">
              Nueva lista
              <input value={newName} onChange={(e) => setNewName(e.target.value)} />
            </label>
            <button type="submit" className="ghost" disabled={!newName.trim()}>
              Crear
            </button>
          </form>
        </div>
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
      </section>

      {!lists && !error && <Skeleton lines={4} />}
      {lists && lists.length === 0 && (
        <EmptyState title="Crea una lista para comparar dónde vender" />
      )}

      {selected !== null && (
        <section className="panel" aria-label="Comparación">
          <AddToList
            listId={selected}
            onAdded={() => {
              loadComparison();
              loadBase();
            }}
          />
          <label className="chip">
            <input
              type="checkbox"
              checked={showAll}
              onChange={(e) => setShowAll(e.target.checked)}
            />
            Incluir plataformas poco prácticas desde España
          </label>
          {comparison && comparison.staleWarning.length > 0 && (
            <p className="message error">
              Tarifas sin verificar desde hace más de 90 días: {comparison.staleWarning.join(', ')}.
            </p>
          )}
          {comparison && comparison.cards.length === 0 && (
            <EmptyState title="La lista está vacía" />
          )}
          {comparison && comparison.cards.length > 0 && (
            <>
              {comparison.bestPlatformId && (
                <p className="best">
                  Mejor para toda la lista: <strong>{name(comparison.bestPlatformId)}</strong> ·{' '}
                  {money(
                    comparison.totals.find((t) => t.platformId === comparison.bestPlatformId)?.net
                      .netCents,
                  )}{' '}
                  netos
                </p>
              )}
              <div className="table-scroll">
                <table className="changes compare">
                  <thead>
                    <tr>
                      <th scope="col">Carta</th>
                      {comparison.platforms.map((p) => (
                        <th key={p.id} scope="col" className="num">
                          {p.name}
                        </th>
                      ))}
                      <th scope="col">
                        <span className="visually-hidden">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparison.cards.map((c) => (
                      <tr key={`${c.cardId}-${c.finish}`}>
                        <td>
                          {c.quantity} × <strong>{c.name}</strong>{' '}
                          <span className="muted">{c.setCode.toUpperCase()}</span>
                        </td>
                        {c.perPlatform.map((x) => (
                          <td
                            key={x.platformId}
                            className={`num ${x.platformId === c.bestPlatformId ? 'best-cell' : ''}`}
                          >
                            {x.net ? money(x.net.netCents) : '—'}
                            {x.unitCents !== null && (
                              <span className="hint"> ({money(x.unitCents)}/u.)</span>
                            )}
                          </td>
                        ))}
                        <td>
                          <button
                            type="button"
                            className="ghost small"
                            onClick={() => removeItem(c.cardId, c.finish)}
                          >
                            Quitar<span className="visually-hidden"> {c.name}</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Toda la lista (un pedido)</th>
                      {comparison.totals.map((t) => (
                        <td
                          key={t.platformId}
                          className={`num ${t.platformId === comparison.bestPlatformId ? 'best-cell' : ''}`}
                        >
                          <strong>{money(t.net.netCents)}</strong>
                          {t.missing > 0 && <span className="hint"> ({t.missing} sin precio)</span>}
                        </td>
                      ))}
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="hint">
                Ingreso neto = precio esperado − comisión − cobro del pago − envío − impuestos. eBay
                y la venta local se estiman con el precio de Cardmarket.
              </p>
            </>
          )}
        </section>
      )}

      <FeeTable
        platforms={platforms}
        onChanged={() => {
          loadBase();
          loadComparison();
        }}
      />
    </div>
  );
}
