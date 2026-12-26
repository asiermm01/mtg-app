import { formatMoney } from '@mtg/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClaudeExplain } from './ClaudeExplain';
import { useAiMode } from './claude';
import { EmptyState, Skeleton } from './ui';

// Realidad › Mayores variaciones (R4, APP-09).

interface Mover {
  cardId: string;
  finish: 'nonfoil' | 'foil' | 'etched';
  name: string;
  setCode: string;
  collectorNumber: string;
  fromCents: number;
  toCents: number;
  changeCents: number;
  changeBasisPoints: number;
  basis: 'cardmarket' | 'average';
  fromDate: string;
  inCollection: number;
  /** Solo en subidas: el precio parece distorsionado (APP-25). */
  anomaly?: { reasons: string[]; lowCents: number } | null;
}

interface MoversResult {
  windowDays: number;
  latestDate: string | null;
  oldestDate: string | null;
  enoughHistory: boolean;
  up: Mover[];
  down: Mover[];
}

interface Hypothesis {
  claim: string;
  evidence: string[];
  reliability: 'confirmado' | 'probable' | 'posible';
}

interface Explanation {
  id: number;
  createdAt: string;
  windowDays: number;
  noClearExplanation: boolean;
  hypotheses: Hypothesis[];
  costCents: number | null;
  model: string | null;
  toolsUsed: Array<string | { sources?: string[] }>;
}

interface Estimate {
  configured: boolean;
  model: string;
  limitCents: number;
  spentCents: number;
  remainingCents: number;
  estimatedCents: number;
}

const FINISH_LABEL = { nonfoil: 'Normal', foil: 'Foil', etched: 'Etched' } as const;

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

function pct(bp: number): string {
  return `${bp >= 0 ? '+' : '−'}${(Math.abs(bp) / 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} %`;
}

function eur(cents: number): string {
  // Los costes de IA son de céntimos: se muestran con 3 decimales si hace falta.
  return cents < 1 ? '< 0,01 €' : formatMoney(cents);
}

/** Fuentes web guardadas con la explicación. Solo enlaces http(s): el texto lo escribe la IA. */
function sourcesOf(e: Explanation): URL[] {
  return e.toolsUsed
    .flatMap((t) => (typeof t === 'string' ? [] : (t.sources ?? [])))
    .flatMap((s) => (URL.canParse(s) ? [new URL(s)] : []))
    .filter((u) => u.protocol === 'https:' || u.protocol === 'http:');
}

function ExplainPanel({
  mover,
  windowDays,
  onClose,
}: {
  mover: Mover;
  windowDays: number;
  onClose: () => void;
}) {
  const mode = useAiMode();
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [past, setPast] = useState<Explanation[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPast = useCallback(() => {
    json<{ explanations: Explanation[] }>(
      `/api/explanations?cardId=${encodeURIComponent(mover.cardId)}&finish=${mover.finish}`,
    )
      .then((r) => setPast(r.explanations))
      .catch(() => setPast([]));
  }, [mover]);

  useEffect(() => {
    if (mode !== 'api') return;
    json<Estimate>('/api/explanations/estimate')
      .then(setEstimate)
      .catch((e: Error) => setError(e.message));
  }, [mode]);

  useEffect(loadPast, [loadPast]);

  // El panel se abre encima de la tabla: si se pulsa desde una fila de abajo, hay que llevar la vista.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  const ask = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await json<{ explanation: Explanation }>('/api/explanations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          cardId: mover.cardId,
          finish: mover.finish,
          windowDays,
          changeBasisPoints: mover.changeBasisPoints,
          confirm: true,
        }),
      });
      setPast((p) => [r.explanation, ...(p ?? [])]);
      const e = await json<Estimate>('/api/explanations/estimate');
      setEstimate(e);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const blocked = estimate
    ? !estimate.configured || estimate.estimatedCents > estimate.remainingCents
    : true;

  return (
    <section
      ref={panel}
      className="panel explain"
      aria-label={`Posible explicación de ${mover.name}`}
    >
      <div className="explain-head">
        <h2>
          {mover.name} <span className="muted">{pct(mover.changeBasisPoints)}</span>
        </h2>
        <button type="button" className="ghost" onClick={onClose}>
          Cerrar
        </button>
      </div>
      {mode === 'claude' && (
        <ClaudeExplain
          target={{ ...mover, anomaly: mover.anomaly ?? null }}
          windowDays={windowDays}
          hasPast={past === null ? null : past.length > 0}
          onSaved={loadPast}
        />
      )}
      {mode === 'api' && (
        <>
          {estimate && (
            <p className="muted">
              {estimate.configured
                ? `Coste estimado: ${eur(estimate.estimatedCents)} con ${estimate.model}. Este mes llevas ${formatMoney(estimate.spentCents)} de ${formatMoney(estimate.limitCents)}.`
                : 'La IA no está configurada: añade ANTHROPIC_API_KEY al archivo .env del servidor y reinícialo.'}
            </p>
          )}
          <div className="actions">
            <button type="button" onClick={ask} disabled={busy || blocked}>
              {busy ? 'Analizando…' : 'Pedir explicación'}
            </button>
          </div>
          {estimate?.configured && blocked && (
            <p className="message error">
              Has llegado al límite mensual de IA. Puedes subirlo en los ajustes.
            </p>
          )}
        </>
      )}
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      {past?.map((e) => (
        <article key={e.id} className="explanation">
          <p className="muted">
            {new Date(e.createdAt).toLocaleString('es-ES', {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}{' '}
            · ventana {e.windowDays} días
            {e.costCents !== null ? ` · coste ${eur(e.costCents)}` : ''}
          </p>
          {e.noClearExplanation && (
            <p className="no-explanation">Sin explicación clara con los datos disponibles.</p>
          )}
          <ul className="hypotheses">
            {e.hypotheses.map((h) => (
              <li key={h.claim}>
                <span className={`reliability ${h.reliability}`}>
                  {h.reliability.toUpperCase()}
                </span>{' '}
                {h.claim}
                {h.evidence.length > 0 && (
                  <ul>
                    {h.evidence.map((ev) => (
                      <li key={ev}>{ev}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {sourcesOf(e).length > 0 && (
            <p className="muted explain-sources">
              Fuentes:{' '}
              {sourcesOf(e).map((u) => (
                <a key={u.href} href={u.href} target="_blank" rel="noreferrer" title={u.href}>
                  {u.hostname.replace(/^www\./, '')}
                </a>
              ))}
            </p>
          )}
        </article>
      ))}
      <p className="hint">
        {mode === 'api'
          ? 'Son hipótesis, no hechos. En modo API la IA solo ve tus datos de precios y el catálogo; no lee noticias.'
          : 'Son hipótesis, no hechos. Claude combina tus datos con noticias de la web y cita las fuentes.'}
      </p>
    </section>
  );
}

function MoverTable({
  title,
  movers,
  onExplain,
}: {
  title: string;
  movers: Mover[];
  onExplain: (m: Mover) => void;
}) {
  return (
    <div className="mover-col">
      <h2>{title}</h2>
      {movers.length === 0 ? (
        <p className="muted">Nada que mostrar.</p>
      ) : (
        <table className="changes">
          <thead>
            <tr>
              <th scope="col">Carta</th>
              <th scope="col" className="num">
                Antes
              </th>
              <th scope="col" className="num">
                Ahora
              </th>
              <th scope="col" className="num">
                Cambio
              </th>
              <th scope="col">
                <span className="visually-hidden">Acciones</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {movers.map((m) => (
              <tr key={`${m.cardId}-${m.finish}`}>
                <td>
                  <strong>{m.name}</strong>
                  <span className="muted">
                    {' '}
                    {m.setCode.toUpperCase()} {m.collectorNumber} · {FINISH_LABEL[m.finish]}
                    {m.inCollection > 0 ? ` · tienes ${m.inCollection}` : ''}
                    {m.basis === 'average' ? ' · media' : ''}
                  </span>
                  {m.anomaly && (
                    <span className="anomaly-badge" title={m.anomaly.reasons.join(' ')}>
                      Posible precio anómalo
                    </span>
                  )}
                </td>
                <td className="num">{formatMoney(m.fromCents)}</td>
                <td className="num">{formatMoney(m.toCents)}</td>
                <td className={`num ${m.changeCents < 0 ? 'down' : 'up'}`}>
                  {pct(m.changeBasisPoints)}
                </td>
                <td>
                  <button type="button" className="ghost" onClick={() => onExplain(m)}>
                    Explicar<span className="visually-hidden"> de {m.name}</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function Movers() {
  const [windowDays, setWindowDays] = useState(7);
  const [scope, setScope] = useState<'market' | 'collection'>('market');
  const [minEuros, setMinEuros] = useState('2');
  const [data, setData] = useState<MoversResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [explaining, setExplaining] = useState<Mover | null>(null);

  useEffect(() => {
    const min = Math.round((Number(minEuros.replace(',', '.')) || 0) * 100);
    setData(null);
    const t = setTimeout(() => {
      json<MoversResult>(`/api/movers?window=${windowDays}&scope=${scope}&minCents=${min}&limit=25`)
        .then((d) => {
          setData(d);
          setError(null);
        })
        .catch((e: Error) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [windowDays, scope, minEuros]);

  return (
    <div className="movers">
      <section className="panel" aria-label="Filtros">
        <div className="filters">
          <fieldset className="field segmented">
            <legend>Periodo</legend>
            {[7, 30, 180].map((w) => (
              <label key={w} className="chip">
                <input
                  type="radio"
                  name="window"
                  checked={windowDays === w}
                  onChange={() => setWindowDays(w)}
                />
                {w} días
              </label>
            ))}
          </fieldset>
          <fieldset className="field segmented">
            <legend>Cartas</legend>
            <label className="chip">
              <input
                type="radio"
                name="scope"
                checked={scope === 'market'}
                onChange={() => setScope('market')}
              />
              Todo el mercado
            </label>
            <label className="chip">
              <input
                type="radio"
                name="scope"
                checked={scope === 'collection'}
                onChange={() => setScope('collection')}
              />
              Mi colección
            </label>
          </fieldset>
          <label className="field">
            Precio actual mínimo (€)
            <input
              inputMode="decimal"
              value={minEuros}
              onChange={(e) => setMinEuros(e.target.value)}
            />
          </label>
        </div>
      </section>

      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <Skeleton lines={6} />}
      {data && !data.enoughHistory && (
        <EmptyState title={`Aún no hay historial de ${windowDays} días`}>
          {data.oldestDate
            ? `El historial empieza el ${new Date(`${data.oldestDate}T00:00:00`).toLocaleDateString('es-ES')}. Actualiza precios con «Cargar también los últimos 90 días» o espera a acumular más.`
            : 'Actualiza los precios en Datos para empezar a acumular historial.'}
        </EmptyState>
      )}
      {explaining && (
        <ExplainPanel
          key={`${explaining.cardId}-${explaining.finish}-${windowDays}`}
          mover={explaining}
          windowDays={windowDays}
          onClose={() => setExplaining(null)}
        />
      )}
      {data?.enoughHistory && (
        <section className="panel mover-grid" aria-label="Variaciones">
          <MoverTable title="Subidas" movers={data.up} onExplain={setExplaining} />
          <MoverTable title="Bajadas" movers={data.down} onExplain={setExplaining} />
        </section>
      )}
    </div>
  );
}
