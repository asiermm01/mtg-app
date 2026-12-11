import { formatMoney } from '@mtg/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { EmptyState, Skeleton } from './ui';

// Realidad › Favoritos (R5, APP-10).

interface AlertRow {
  id: number;
  kind: 'change_pct' | 'below_price' | 'above_price';
  threshold: number;
  lastTriggeredAt: string | null;
}

interface Favorite {
  cardId: string;
  finish: 'nonfoil' | 'foil' | 'etched';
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

export interface TriggeredAlert {
  id: number;
  kind: AlertRow['kind'];
  threshold: number;
  name: string;
  currentCents: number;
  referenceCents: number | null;
  link: string;
}

const FINISH_LABEL = { nonfoil: 'Normal', foil: 'Foil', etched: 'Etched' } as const;

function money(c: number | null): string {
  return c === null ? '—' : formatMoney(c);
}

export function describeAlert(a: { kind: AlertRow['kind']; threshold: number }): string {
  if (a.kind === 'change_pct') return `variación de ±${a.threshold} % desde que la añadiste`;
  if (a.kind === 'below_price') return `baja de ${formatMoney(a.threshold)}`;
  return `supera ${formatMoney(a.threshold)}`;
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

function AlertForm({ fav, onSaved }: { fav: Favorite; onSaved: () => void }) {
  const [kind, setKind] = useState<AlertRow['kind']>('change_pct');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(value.replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) {
      setError('Escribe un número mayor que 0.');
      return;
    }
    try {
      await send('POST', '/api/alerts', {
        targetType: 'favorite',
        targetRef: `${fav.cardId}|${fav.finish}`,
        kind,
        threshold: kind === 'change_pct' ? Math.round(n) : Math.round(n * 100),
      });
      setValue('');
      setError(null);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <form className="alert-form" onSubmit={submit}>
      <label className="field">
        Nueva alerta
        <select value={kind} onChange={(e) => setKind(e.target.value as AlertRow['kind'])}>
          <option value="change_pct">Variación (%)</option>
          <option value="below_price">Baja de (€)</option>
          <option value="above_price">Supera (€)</option>
        </select>
      </label>
      <label className="field">
        {kind === 'change_pct' ? 'Porcentaje' : 'Precio en €'}
        <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      <button type="submit" className="ghost">
        Añadir alerta
      </button>
      {error && <span className="message error">{error}</span>}
    </form>
  );
}

export function Favorites() {
  const [favorites, setFavorites] = useState<Favorite[] | null>(null);
  const [triggered, setTriggered] = useState<TriggeredAlert[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [f, t] = await Promise.all([
        fetch('/api/favorites').then((r) => r.json() as Promise<{ favorites: Favorite[] }>),
        fetch('/api/alerts/triggered').then(
          (r) => r.json() as Promise<{ alerts: TriggeredAlert[] }>,
        ),
      ]);
      setFavorites(f.favorites);
      setTriggered(t.alerts);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const act = (p: Promise<void>) => p.then(load).catch((e: Error) => setError(e.message));

  const remove = (f: Favorite) => {
    if (
      !window.confirm(
        `¿Quitar ${f.name} (${FINISH_LABEL[f.finish]}) de favoritos? Se borrarán sus alertas.`,
      )
    )
      return;
    act(send('DELETE', `/api/favorites/${encodeURIComponent(f.cardId)}/${f.finish}?confirm=true`));
  };

  return (
    <div className="favorites">
      {triggered.length > 0 && (
        <section className="panel alerts-panel" aria-label="Alertas activas">
          <h2>Alertas que se cumplen</h2>
          <ul>
            {triggered.map((a) => (
              <li key={a.id}>
                <a href={a.link}>{a.name}</a>: {describeAlert(a)} · ahora{' '}
                {formatMoney(a.currentCents)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      {!favorites && !error && <Skeleton lines={4} />}
      {favorites && favorites.length === 0 && (
        <EmptyState title="Aún no tienes favoritos">
          Busca una carta en «Buscar cartas» y pulsa «Añadir a favoritos». No hace falta que esté en
          tu colección.
        </EmptyState>
      )}
      {favorites && favorites.length > 0 && (
        <ul className="fav-list">
          {favorites.map((f) => (
            <li key={`${f.cardId}-${f.finish}`} className="panel fav">
              {f.imageSmall ? (
                <img src={f.imageSmall} alt="" width={88} height={123} loading="lazy" />
              ) : (
                <div className="grid-placeholder fav-img" aria-hidden="true" />
              )}
              <div className="fav-body">
                <div className="fav-head">
                  <h3>
                    {f.name}{' '}
                    <span className="muted">
                      {f.setCode.toUpperCase()} {f.collectorNumber} · {FINISH_LABEL[f.finish]}
                      {f.inCollection > 0 ? ` · tienes ${f.inCollection}` : ''}
                    </span>
                  </h3>
                  <button type="button" className="ghost" onClick={() => remove(f)}>
                    Quitar<span className="visually-hidden"> {f.name}</span>
                  </button>
                </div>
                <div className="price-pair">
                  <div>
                    <span className="label">Cardmarket</span>
                    <strong>{money(f.cardmarketCents)}</strong>
                  </div>
                  <div>
                    <span className="label">Media de plataformas</span>
                    <strong>{money(f.platformAvgCents)}</strong>
                  </div>
                  <div>
                    <span className="label">
                      Desde que la añadiste ({new Date(f.addedAt).toLocaleDateString('es-ES')})
                    </span>
                    <strong className={(f.changeCents ?? 0) < 0 ? 'down-text' : 'up-text'}>
                      {f.changeCents === null
                        ? '—'
                        : `${f.changeCents >= 0 ? '+' : '−'}${formatMoney(Math.abs(f.changeCents))}`}
                      {f.changeBasisPoints !== null && (
                        <span className="muted">
                          {' '}
                          ({(f.changeBasisPoints / 100).toFixed(1).replace('.', ',')} %)
                        </span>
                      )}
                    </strong>
                  </div>
                </div>
                <label className="field">
                  Notas
                  <input
                    defaultValue={f.note ?? ''}
                    placeholder="Por qué la sigues"
                    onBlur={(e) => {
                      if ((e.target.value.trim() || null) !== f.note) {
                        act(
                          send(
                            'PATCH',
                            `/api/favorites/${encodeURIComponent(f.cardId)}/${f.finish}`,
                            {
                              note: e.target.value,
                            },
                          ),
                        );
                      }
                    }}
                  />
                </label>
                {f.alerts.length > 0 && (
                  <ul className="alert-list">
                    {f.alerts.map((a) => (
                      <li key={a.id}>
                        {a.lastTriggeredAt ? '🔔 ' : ''}Avisar si {describeAlert(a)}
                        <button
                          type="button"
                          className="ghost small"
                          onClick={() => act(send('DELETE', `/api/alerts/${a.id}`))}
                        >
                          Quitar alerta
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <AlertForm fav={f} onSaved={load} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
