import { useCallback, useEffect, useState } from 'react';
import { api, type CatalogStatus, type PriceStatus } from './api';

// Actualización de datos bajo demanda (decisión D9: nada se descarga solo).

function formatDateTime(iso: string | null): string {
  if (!iso) return 'nunca';
  return new Date(iso).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(`${iso}T00:00:00`).toLocaleDateString('es-ES', { dateStyle: 'medium' });
}

const CATALOG_MESSAGES: Record<string, string> = {
  imported: 'Catálogo actualizado.',
  up_to_date: 'El catálogo ya estaba al día.',
  skipped_recent:
    'El catálogo se actualizó hace menos de 24 horas. Scryfall pide no descargarlo más a menudo.',
};

/** Convierte las URL de un aviso en enlaces (p. ej. la de hayahora.futbol). */
function Linkified({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s)]+)/g);
  return (
    <>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: trozos fijos de un texto
          <a key={i} href={p} target="_blank" rel="noreferrer">
            {p.replace(/^https?:\/\//, '')}
          </a>
        ) : (
          p
        ),
      )}
    </>
  );
}

interface SourceCheck {
  id: string;
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

/** Comprueba en unos segundos si cada fuente responde (sin descargar nada pesado). */
function ConnectionCheck() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ checks: SourceCheck[]; hint: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = () => {
    setBusy(true);
    setError(null);
    fetch('/api/sources/check')
      .then((r) => r.json() as Promise<{ checks: SourceCheck[]; hint: string | null }>)
      .then(setResult)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="source-check">
      <div className="actions">
        <button type="button" className="ghost" onClick={run} disabled={busy}>
          {busy ? 'Comprobando…' : 'Comprobar conexión con las fuentes'}
        </button>
        <span className="muted">
          Útil en días de partido: tarda unos segundos y no descarga nada.
        </span>
      </div>
      {result && (
        <ul className="source-list">
          {result.checks.map((c) => (
            <li key={c.id} className={c.ok ? 'ok' : 'fail'}>
              <span aria-hidden="true">{c.ok ? '●' : '○'}</span> <strong>{c.name}</strong>:{' '}
              {c.ok ? `responde (${c.ms} ms)` : c.detail}
            </li>
          ))}
        </ul>
      )}
      {result?.hint && (
        <p className="message error" role="alert">
          <Linkified text={result.hint} />
        </p>
      )}
      {error && <p className="message error">{error}</p>}
    </div>
  );
}

export function DataPanel({ onUpdated }: { onUpdated: () => void }) {
  const [catalog, setCatalog] = useState<CatalogStatus | null>(null);
  const [prices, setPrices] = useState<PriceStatus | null>(null);
  const [backfill, setBackfill] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [c, p] = await Promise.all([api.catalogStatus(), api.priceStatus()]);
      setCatalog(c);
      setPrices(p);
      setError(null);
      return c.running || p.running;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  }, []);

  const running = Boolean(catalog?.running || prices?.running);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Mientras haya una actualización en marcha, se consulta el estado cada 2 segundos.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      const still = await refresh();
      if (!still) onUpdated();
    }, 2000);
    return () => clearInterval(timer);
  }, [running, refresh, onUpdated]);

  const start = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const day = prices?.lastReport?.day;
  const warnings = prices?.lastReport?.warnings ?? [];

  return (
    <section className="panel" aria-label="Actualización de datos">
      <p className="muted">
        Nada se descarga solo: los datos se actualizan cuando pulsas el botón.
      </p>
      <div className="data-grid">
        <article className="data-card">
          <h3>Catálogo de cartas</h3>
          <dl>
            <dt>Cartas</dt>
            <dd>{catalog ? catalog.cards.toLocaleString('es-ES') : '…'}</dd>
            <dt>Última actualización</dt>
            <dd>{formatDateTime(catalog?.importedAt ?? null)}</dd>
          </dl>
          <button type="button" disabled={running} onClick={() => start(api.syncCatalog)}>
            {catalog?.running ? 'Actualizando catálogo…' : 'Actualizar catálogo'}
          </button>
          {catalog?.last && !catalog.running && (
            <p className={catalog.last.status === 'error' ? 'message error' : 'message'}>
              {catalog.last.status === 'error' ? (
                <>
                  Error: <Linkified text={catalog.last.message ?? ''} />
                </>
              ) : (
                CATALOG_MESSAGES[catalog.last.status]
              )}
            </p>
          )}
        </article>

        <article className="data-card">
          <h3>Precios</h3>
          <dl>
            <dt>Precios a fecha de</dt>
            <dd>{formatDate(prices?.asOfDate ?? null)}</dd>
            <dt>Historial</dt>
            <dd>
              {prices && prices.history.days > 0
                ? `${prices.history.days} días (${formatDate(prices.history.from)} – ${formatDate(prices.history.to)})`
                : 'sin datos'}
            </dd>
            <dt>Precios guardados</dt>
            <dd>
              {day
                ? `${day.kept.toLocaleString('es-ES')} de cartas de 1 € o más (${day.dropped.toLocaleString('es-ES')} descartados por baratos)`
                : '—'}
            </dd>
            <dt>Última actualización</dt>
            <dd>{formatDateTime(prices?.importedAt ?? null)}</dd>
          </dl>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={backfill}
              disabled={running}
              onChange={(e) => setBackfill(e.target.checked)}
            />
            Cargar también los últimos 90 días (la primera vez; tarda varios minutos)
          </label>
          <button
            type="button"
            disabled={running || !catalog?.cards}
            onClick={() => start(() => api.syncPrices(backfill))}
          >
            {prices?.running ? 'Actualizando precios…' : 'Actualizar precios'}
          </button>
          {!catalog?.cards && <p className="message">Primero actualiza el catálogo.</p>}
          {prices?.lastError && !prices.running && (
            <p className="message error">
              Error: <Linkified text={prices.lastError.message} />
            </p>
          )}
          {warnings.length > 0 && !prices?.running && (
            <ul className="warnings">
              {warnings.map((w) => (
                <li key={w}>
                  <Linkified text={w} />
                </li>
              ))}
            </ul>
          )}
        </article>
      </div>
      <ConnectionCheck />
      {error && <p className="message error">No se pudo consultar el servidor: {error}</p>}
    </section>
  );
}
