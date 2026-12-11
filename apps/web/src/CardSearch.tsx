import { formatMoney } from '@mtg/shared';
import { useEffect, useState } from 'react';
import { api, type CardRecord, type FinishPrices, type NameMatch } from './api';
import { FavoriteStars } from './FavoriteStars';
import { PriceChart } from './PriceChart';

// Buscador provisional para ver cartas y sus precios. El diseño definitivo llega en APP-05.

const FINISH_LABEL: Record<FinishPrices['finish'], string> = {
  nonfoil: 'Normal',
  foil: 'Foil',
  etched: 'Etched',
};

const TYPE_LABEL: Record<string, string> = {
  trend: 'tendencia',
  avg: 'media',
  low: 'mínimo',
  avg1: 'media 1 día',
  avg7: 'media 7 días',
  avg30: 'media 30 días',
  retail: 'venta',
  buylist: 'recompra',
};

const TYPE_ORDER = ['trend', 'low', 'avg', 'avg1', 'avg7', 'avg30', 'retail', 'buylist'];

function sortSources(sources: FinishPrices['sources']): FinishPrices['sources'] {
  return [...sources].sort(
    (a, b) =>
      a.sourceName.localeCompare(b.sourceName) ||
      TYPE_ORDER.indexOf(a.priceType) - TYPE_ORDER.indexOf(b.priceType),
  );
}

function money(cents: number | null): string {
  return cents === null ? '—' : formatMoney(cents);
}

export function CardSearch({ refreshKey }: { refreshKey: number }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<NameMatch[]>([]);
  const [selected, setSelected] = useState<NameMatch | null>(null);
  const [printings, setPrintings] = useState<CardRecord[]>([]);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [prices, setPrices] = useState<FinishPrices[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Búsqueda con una pequeña espera para no consultar en cada tecla.
  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([]);
      return;
    }
    const timer = setTimeout(() => {
      api
        .search(query)
        .then((r) => setResults(r.results))
        .catch((err: Error) => setError(err.message));
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!selected) return;
    api
      .printings(selected.oracleId)
      .then((r) => {
        setPrintings(r.printings);
        setPrintingId(r.printings[0]?.id ?? null);
      })
      .catch((err: Error) => setError(err.message));
  }, [selected]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey vuelve a pedir los precios tras actualizar
  useEffect(() => {
    if (!printingId) return;
    setPrices(null);
    api
      .prices(printingId)
      .then((r) => setPrices(r.finishes))
      .catch((err: Error) => setError(err.message));
  }, [printingId, refreshKey]);

  const printing = printings.find((p) => p.id === printingId);
  const image = printing?.imageUris?.front?.normal;

  return (
    <section className="panel" aria-label="Buscador de cartas">
      <input
        className="search-input"
        type="search"
        placeholder="Nombre de la carta, por ejemplo: etali"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Nombre de la carta"
      />
      {error && <p className="message error">{error}</p>}
      {results.length > 0 && (
        <ul className="results">
          {results.map((r) => (
            <li key={r.oracleId}>
              <button
                type="button"
                className={selected?.oracleId === r.oracleId ? 'result active' : 'result'}
                onClick={() => setSelected(r)}
              >
                {r.name}
                {r.kind !== 'card' && (
                  <span className="tag">{r.kind === 'token' ? 'ficha' : r.kind}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      {selected && printing && (
        <div className="card-detail">
          {image ? (
            <img src={image} alt={printing.name} className="card-image" width={244} height={340} />
          ) : (
            <div className="card-image placeholder">Sin imagen</div>
          )}
          <div className="card-info">
            <h3>{printing.name}</h3>
            <label className="field">
              Edición
              <select value={printingId ?? ''} onChange={(e) => setPrintingId(e.target.value)}>
                {printings.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.setName} ({p.setCode.toUpperCase()}) · nº {p.collectorNumber}
                    {p.lang !== 'en' ? ` · ${p.lang}` : ''}
                  </option>
                ))}
              </select>
            </label>

            <FavoriteStars cardId={printing.id} finishes={printing.finishes ?? []} />
            {prices === null && <p className="muted">Cargando precios…</p>}
            {prices?.length === 0 && (
              <p className="muted">
                Sin precios guardados: vale menos de 1 € o aún no has actualizado los precios.
              </p>
            )}
            {prices?.map((f) => (
              <div key={f.finish} className="finish">
                <h4>{FINISH_LABEL[f.finish]}</h4>
                <div className="price-pair">
                  <div>
                    <span className="label">Cardmarket</span>
                    <strong>{money(f.cardmarketCents)}</strong>
                  </div>
                  <div>
                    <span className="label">Media de plataformas</span>
                    <strong>{money(f.platformAvgCents)}</strong>
                    <span className="hint">orientativa, incluye precios de EE. UU.</span>
                  </div>
                </div>
                <PriceChart points={f.history} />
                <details>
                  <summary>Detalle por fuente</summary>
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Fuente</th>
                        <th scope="col">Tipo</th>
                        <th scope="col">Precio</th>
                        <th scope="col">En euros</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortSources(f.sources).map((s) => (
                        <tr key={`${s.sourceId}-${s.priceType}`}>
                          <td>{s.sourceName}</td>
                          <td>{TYPE_LABEL[s.priceType] ?? s.priceType}</td>
                          <td>
                            {formatMoney(s.amountCents, s.currency === 'USD' ? 'USD' : 'EUR')}
                          </td>
                          <td>{money(s.eurCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
