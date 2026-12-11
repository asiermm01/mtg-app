import { formatMoney } from '@mtg/shared';
import { useCallback, useEffect, useState } from 'react';
import { api, type NameMatch } from './api';
import { EmptyState, Skeleton } from './ui';

// Ficción › Especulación (F2, APP-15).

interface Metrics {
  baseRateTrain: number;
  baseRateTest: number;
  brierModel: number;
  brierBaseline: number;
  auc: number | null;
  betterThanBaseline: boolean;
}

interface Run {
  runId: number;
  createdAt: string;
  horizonWeeks: number;
  threshold: number;
  status: 'ok' | 'insufficient_data';
  message: string;
  trainSamples: number;
  testSamples: number;
  trainUntil: string | null;
  testFrom: string | null;
  up: Metrics | null;
  down: Metrics | null;
}

interface Forecast {
  horizonWeeks: number;
  threshold: number;
  probabilityUp: number | null;
  probabilityDown: number | null;
  baseRateUp: number | null;
  baseRateDown: number | null;
  validated: boolean;
  betterThanBaseline: { up: boolean; down: boolean } | null;
  note: string;
}

interface PredictionRow {
  id: number;
  origin: string;
  name: string;
  horizon_weeks: number;
  direction: string;
  probability: number | null;
  price_at_creation_cents: number;
  due_at: string;
  resolved_at: string | null;
  outcome_price_cents: number | null;
  hit: number | null;
}

const pct = (v: number | null | undefined) =>
  v === null || v === undefined
    ? '—'
    : `${(v * 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} %`;

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

function MetricRow({ label, m }: { label: string; m: Metrics | null }) {
  if (!m) return null;
  return (
    <tr>
      <th scope="row">{label}</th>
      <td className="num">{m.brierModel.toFixed(4)}</td>
      <td className="num">{m.brierBaseline.toFixed(4)}</td>
      <td className="num">{m.auc === null ? '—' : m.auc.toFixed(2)}</td>
      <td className="num">{pct(m.baseRateTest)}</td>
      <td className={m.betterThanBaseline ? 'up' : 'down'}>
        {m.betterThanBaseline ? 'Mejora a la base' : 'No la mejora'}
      </td>
    </tr>
  );
}

export function Speculation() {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [predictions, setPredictions] = useState<{
    byOrigin: Array<{ origin: string; total: number; resolved: number; hits: number }>;
    recent: PredictionRow[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<NameMatch | null>(null);
  const [results, setResults] = useState<NameMatch[]>([]);
  const [cardId, setCardId] = useState<string | null>(null);
  const [forecasts, setForecasts] = useState<Forecast[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(() => {
    json<{ runs: Run[]; predictions: typeof predictions }>('/api/speculation')
      .then((r) => {
        setRuns(r.runs);
        setPredictions(r.predictions);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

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

  const runBacktest = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await json<{ runs: Run[] }>('/api/speculation/backtest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      setRuns(r.runs);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pick = async (m: NameMatch) => {
    setPicked(m);
    setQuery(m.name);
    setResults([]);
    setMessage(null);
    // Se usa la edición normal más reciente con precio.
    const printings = (await api.printings(m.oracleId)).printings;
    for (const p of printings) {
      const f = await json<{ forecasts: Forecast[]; features: Record<string, number> | null }>(
        `/api/speculation/card/${p.id}`,
      );
      if (f.features || p === printings.at(-1)) {
        setCardId(p.id);
        setForecasts(f.forecasts);
        break;
      }
    }
  };

  const save = async (horizonWeeks: number, direction: 'up' | 'down') => {
    try {
      await json('/api/speculation/predictions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cardId, horizonWeeks, direction }),
      });
      setMessage('Predicción guardada: se comprobará al vencer.');
      load();
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  return (
    <div className="speculation">
      <section className="panel" aria-label="Modelo">
        <h2>Modelo y su acierto histórico</h2>
        <p className="muted">
          Regresión logística con momento y volatilidad del precio, popularidad en Commander, lista
          reservada y tiempo desde la última impresión. Se valida con datos pasados sin mirar el
          futuro y se compara con la línea base: la frecuencia histórica de subidas o bajadas de más
          del 10 %.
        </p>
        <button type="button" onClick={runBacktest} disabled={busy}>
          {busy ? 'Calculando…' : 'Recalcular backtesting'}
        </button>
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
        {!runs && !error && <Skeleton lines={3} />}
        {runs && runs.length === 0 && (
          <EmptyState title="Aún no hay backtesting">
            Púlsalo tras actualizar precios con historial.
          </EmptyState>
        )}
        {runs?.map((r) => (
          <div key={r.runId} className="run">
            <h3>
              {r.horizonWeeks} semanas · umbral ±{Math.round(r.threshold * 100)} %
            </h3>
            <p
              className={
                r.status === 'ok' && (r.up?.betterThanBaseline || r.down?.betterThanBaseline)
                  ? 'muted'
                  : 'message error'
              }
            >
              {r.message}
            </p>
            {r.status === 'ok' && (
              <>
                <p className="hint">
                  Entrenado hasta el {r.trainUntil} ({r.trainSamples} muestras) y probado desde el{' '}
                  {r.testFrom} ({r.testSamples}). Brier: más bajo es mejor.
                </p>
                <div className="table-scroll">
                  <table className="changes">
                    <thead>
                      <tr>
                        <th scope="col">Dirección</th>
                        <th scope="col" className="num">
                          Brier modelo
                        </th>
                        <th scope="col" className="num">
                          Brier base
                        </th>
                        <th scope="col" className="num">
                          AUC
                        </th>
                        <th scope="col" className="num">
                          Frecuencia real
                        </th>
                        <th scope="col">Veredicto</th>
                      </tr>
                    </thead>
                    <tbody>
                      <MetricRow label="Sube" m={r.up} />
                      <MetricRow label="Baja" m={r.down} />
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        ))}
      </section>

      <section className="panel" aria-label="Probabilidad de una carta">
        <h2>Probabilidad de una carta</h2>
        <label className="field">
          Carta
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nombre de la carta"
          />
        </label>
        {results.length > 0 && (
          <ul className="results">
            {results.map((r) => (
              <li key={r.oracleId}>
                <button type="button" className="result" onClick={() => pick(r)}>
                  {r.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {forecasts && (
          <div className="horizons">
            {forecasts.map((f) => (
              <div key={f.horizonWeeks} className="horizon">
                <span className="label">{f.horizonWeeks} semanas</span>
                {f.probabilityUp !== null && f.probabilityDown !== null ? (
                  <>
                    <span>
                      Sube más del {Math.round(f.threshold * 100)} %:{' '}
                      <strong>{pct(f.probabilityUp)}</strong>{' '}
                      <span className="hint">(base {pct(f.baseRateUp)})</span>
                    </span>
                    <span>
                      Baja más del {Math.round(f.threshold * 100)} %:{' '}
                      <strong>{pct(f.probabilityDown)}</strong>{' '}
                      <span className="hint">(base {pct(f.baseRateDown)})</span>
                    </span>
                    <div className="actions">
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => save(f.horizonWeeks, 'up')}
                      >
                        Guardar «sube»
                      </button>
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => save(f.horizonWeeks, 'down')}
                      >
                        Guardar «baja»
                      </button>
                    </div>
                  </>
                ) : null}
                <span className="hint">{f.note}</span>
              </div>
            ))}
          </div>
        )}
        {forecasts && forecasts.length === 0 && (
          <p className="muted">Primero calcula el backtesting.</p>
        )}
        {message && (
          <p className="message" role="status">
            {message}
          </p>
        )}
        <p className="hint">La probabilidad sale del modelo. No es asesoramiento financiero.</p>
      </section>

      {predictions && predictions.recent.length > 0 && (
        <section className="panel" aria-label="Predicciones guardadas">
          <h2>Predicciones guardadas</h2>
          <ul className="summary-list">
            {predictions.byOrigin.map((o) => (
              <li key={o.origin}>
                {o.origin === 'model'
                  ? 'Modelo'
                  : o.origin === 'summary'
                    ? 'Resúmenes con IA'
                    : o.origin}
                : {o.resolved} resueltas de {o.total}
                {o.resolved ? `, acierto ${pct(o.hits / o.resolved)}` : ''}
              </li>
            ))}
          </ul>
          <div className="table-scroll">
            <table className="changes">
              <thead>
                <tr>
                  <th scope="col">Carta</th>
                  <th scope="col">Predicción</th>
                  <th scope="col" className="num">
                    Precio inicial
                  </th>
                  <th scope="col">Vence</th>
                  <th scope="col">Resultado</th>
                </tr>
              </thead>
              <tbody>
                {predictions.recent.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>
                      {p.direction === 'up' ? 'Sube' : p.direction === 'down' ? 'Baja' : 'Estable'}{' '}
                      a {p.horizon_weeks} semanas
                      {p.probability !== null ? ` (${pct(p.probability)})` : ''}
                    </td>
                    <td className="num">{formatMoney(p.price_at_creation_cents)}</td>
                    <td>{new Date(p.due_at).toLocaleDateString('es-ES')}</td>
                    <td className={p.hit === 1 ? 'up' : p.hit === 0 ? 'down' : ''}>
                      {p.resolved_at
                        ? `${p.hit ? 'Acierto' : 'Fallo'} · ${formatMoney(p.outcome_price_cents ?? 0)}`
                        : 'Pendiente'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
