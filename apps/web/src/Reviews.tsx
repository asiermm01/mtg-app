import { formatMoney } from '@mtg/shared';
import { useCallback, useEffect, useState } from 'react';
import { PriceChart, type PricePoint } from './PriceChart';
import { EmptyState, MetricCard, Skeleton } from './ui';

// Realidad › Revisión de precios (R3, APP-08).

interface ReviewSummary {
  id: number;
  createdAt: string;
  dataDate: string;
  totalCardmarketCents: number;
  totalPlatformAvgCents: number;
  unpricedCount: number;
  itemCount: number;
  note: string | null;
}

interface ItemChange {
  cardId: string;
  finish: 'nonfoil' | 'foil' | 'etched';
  qty: number;
  isFavorite: boolean;
  isProxy: boolean;
  before: number | null;
  after: number | null;
  unitChangeCents: number | null;
  totalChangeCents: number | null;
  changeBasisPoints: number | null;
  highlighted: boolean;
  name: string;
  setCode: string;
  collectorNumber: string;
}

interface Comparison {
  review: ReviewSummary;
  against: ReviewSummary | null;
  totalChangeCardmarketCents: number | null;
  totalChangeAverageCents: number | null;
  items: ItemChange[];
}

const FINISH_LABEL = { nonfoil: 'Normal', foil: 'Foil', etched: 'Etched' } as const;
const MAX_ROWS = 300;

function money(cents: number | null): string {
  return cents === null ? '—' : formatMoney(cents);
}

function signed(cents: number | null): string | undefined {
  if (cents === null) return undefined;
  return `${cents >= 0 ? '+' : '−'}${formatMoney(Math.abs(cents))}`;
}

function percent(bp: number | null): string {
  if (bp === null) return '—';
  return `${bp >= 0 ? '+' : '−'}${(Math.abs(bp) / 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} %`;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

export function Reviews() {
  const [reviews, setReviews] = useState<ReviewSummary[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [against, setAgainst] = useState<string>('');
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [onlyHighlighted, setOnlyHighlighted] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cardHistory, setCardHistory] = useState<{ item: ItemChange; points: PricePoint[] } | null>(
    null,
  );

  const loadList = useCallback(async () => {
    try {
      const r = await json<{ reviews: ReviewSummary[] }>('/api/reviews');
      setReviews(r.reviews);
      setSelected((s) => s ?? r.reviews.at(-1)?.id ?? null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (selected === null) return;
    setComparison(null);
    setCardHistory(null);
    json<Comparison>(`/api/reviews/${selected}${against ? `?against=${against}` : ''}`)
      .then(setComparison)
      .catch((err: Error) => setError(err.message));
  }, [selected, against]);

  const review = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await json<{ review: ReviewSummary }>('/api/reviews', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ note }),
      });
      setNote('');
      setAgainst('');
      setSelected(r.review.id);
      await loadList();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const showHistory = async (item: ItemChange) => {
    const r = await json<{
      history: Array<{
        date: string;
        cardmarketCents: number | null;
        platformAvgCents: number | null;
      }>;
    }>(`/api/reviews/card/${encodeURIComponent(item.cardId)}?finish=${item.finish}`);
    setCardHistory({ item, points: r.history });
  };

  const items = comparison?.items.filter((i) => !onlyHighlighted || i.highlighted) ?? [];
  const valuePoints: PricePoint[] = (reviews ?? []).map((r) => ({
    date: r.createdAt.slice(0, 10),
    cardmarketCents: r.totalCardmarketCents,
    platformAvgCents: r.totalPlatformAvgCents,
  }));

  return (
    <div className="reviews">
      <section className="panel" aria-label="Nueva revisión">
        <p className="muted">
          Guarda el precio de tu colección, favoritos y proxies con los datos ya descargados (no
          descarga nada). Para precios nuevos, primero pulsa «Actualizar precios» en Datos. Las
          revisiones no se pueden modificar.
        </p>
        <div className="actions">
          <label className="field note-field">
            Nota (opcional)
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="p. ej. tras el anuncio de bans"
            />
          </label>
          <button type="button" onClick={review} disabled={busy}>
            {busy ? 'Revisando…' : 'Revisar precios'}
          </button>
          {reviews && reviews.length > 0 && (
            <a className="button-link" href="/api/reviews/export.csv" download>
              Exportar historial (CSV)
            </a>
          )}
        </div>
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
      </section>

      {!reviews && !error && <Skeleton lines={4} />}
      {reviews && reviews.length === 0 && (
        <EmptyState title="Aún no hay revisiones">
          Pulsa «Revisar precios» para guardar la primera. Necesitas cartas en la colección,
          favoritos o proxies.
        </EmptyState>
      )}

      {reviews && reviews.length > 1 && (
        <section className="panel" aria-label="Valor de la colección por revisión">
          <h2>Valor de la colección por revisión</h2>
          <PriceChart points={valuePoints} caption={`${reviews.length} revisiones`} />
        </section>
      )}

      {reviews && reviews.length > 0 && (
        <section className="panel" aria-label="Detalle de la revisión">
          <div className="filters">
            <label className="field">
              Revisión
              <select
                value={selected ?? ''}
                onChange={(e) => {
                  setSelected(Number(e.target.value));
                  setAgainst('');
                }}
              >
                {[...reviews].reverse().map((r) => (
                  <option key={r.id} value={r.id}>
                    #{r.id} · {when(r.createdAt)}
                    {r.note ? ` · ${r.note}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Comparar con
              <select value={against} onChange={(e) => setAgainst(e.target.value)}>
                <option value="">La anterior</option>
                {reviews
                  .filter((r) => r.id !== selected)
                  .reverse()
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      #{r.id} · {when(r.createdAt)}
                    </option>
                  ))}
              </select>
            </label>
          </div>

          {!comparison && <Skeleton lines={3} />}
          {comparison && (
            <>
              <div className="metrics">
                <MetricCard
                  label="Valor (Cardmarket)"
                  value={money(comparison.review.totalCardmarketCents)}
                  change={signed(comparison.totalChangeCardmarketCents)}
                  hint={
                    comparison.against
                      ? `frente a la revisión #${comparison.against.id}`
                      : 'primera revisión'
                  }
                />
                <MetricCard
                  label="Valor (media de plataformas)"
                  value={money(comparison.review.totalPlatformAvgCents)}
                  change={signed(comparison.totalChangeAverageCents)}
                />
                <MetricCard
                  label="Cartas revisadas"
                  value={String(comparison.review.itemCount)}
                  hint={`precios del ${new Date(`${comparison.review.dataDate}T00:00:00`).toLocaleDateString('es-ES')}`}
                />
                <MetricCard
                  label="Sin precio"
                  value={String(comparison.review.unpricedCount)}
                  hint="no suman al valor"
                />
              </div>

              <div className="view-switch">
                <label className="chip">
                  <input
                    type="checkbox"
                    checked={onlyHighlighted}
                    onChange={(e) => setOnlyHighlighted(e.target.checked)}
                  />
                  Solo cambios de 1 € o más por unidad
                </label>
                <span className="muted">{items.length} cartas</span>
              </div>

              {items.length === 0 ? (
                <EmptyState title="No hay cartas que mostrar" />
              ) : (
                <div className="table-scroll">
                  <table className="changes">
                    <thead>
                      <tr>
                        <th scope="col">Carta</th>
                        <th scope="col">Tipo</th>
                        <th scope="col" className="num">
                          Antes
                        </th>
                        <th scope="col" className="num">
                          Ahora
                        </th>
                        <th scope="col" className="num">
                          Cambio por unidad
                        </th>
                        <th scope="col" className="num">
                          %
                        </th>
                        <th scope="col" className="num">
                          Cambio en tu colección
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.slice(0, MAX_ROWS).map((i) => (
                        <tr
                          key={`${i.cardId}-${i.finish}`}
                          className={i.highlighted ? 'highlighted' : undefined}
                        >
                          <td>
                            <button type="button" className="link" onClick={() => showHistory(i)}>
                              {i.name}
                            </button>
                            <span className="muted">
                              {' '}
                              {i.setCode.toUpperCase()} {i.collectorNumber} ·{' '}
                              {FINISH_LABEL[i.finish]}
                            </span>
                          </td>
                          <td>
                            {[
                              i.qty > 0 ? `colección ×${i.qty}` : null,
                              i.isFavorite ? 'favorito' : null,
                              i.isProxy ? 'proxy' : null,
                            ]
                              .filter(Boolean)
                              .join(', ')}
                          </td>
                          <td className="num">{money(i.before)}</td>
                          <td className="num">{money(i.after)}</td>
                          <td className={`num ${(i.unitChangeCents ?? 0) < 0 ? 'down' : 'up'}`}>
                            {signed(i.unitChangeCents) ?? '—'}
                          </td>
                          <td className="num">{percent(i.changeBasisPoints)}</td>
                          <td className="num">
                            {i.qty > 0 ? (signed(i.totalChangeCents) ?? '—') : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {items.length > MAX_ROWS && (
                    <p className="muted">
                      Se muestran los {MAX_ROWS} mayores cambios; el resto está en la exportación
                      CSV.
                    </p>
                  )}
                </div>
              )}

              {cardHistory && (
                <div className="card-history">
                  <h3>
                    Historial de {cardHistory.item.name} ({FINISH_LABEL[cardHistory.item.finish]})
                  </h3>
                  {cardHistory.points.length >= 2 ? (
                    <PriceChart
                      points={cardHistory.points}
                      caption={`${cardHistory.points.length} revisiones`}
                    />
                  ) : (
                    <p className="muted">
                      Solo aparece en una revisión; el gráfico necesita al menos dos.
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
