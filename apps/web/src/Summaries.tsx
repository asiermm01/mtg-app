import { formatMoney } from '@mtg/shared';
import { useCallback, useEffect, useState } from 'react';
import { ClaudeHandoff, summaryInstruction, useAiMode } from './claude';
import { EmptyState, MetricCard, Skeleton } from './ui';

// Realidad › Resúmenes (R8, APP-13).

type Period = 'week' | 'month' | 'half_year';

interface SummaryMover {
  cardId: string;
  finish: string;
  name: string;
  setCode: string;
  fromCents: number;
  toCents: number;
  changeBasisPoints: number;
  inCollection: number;
}

interface Recommendation {
  cardId: string;
  name: string;
  action: 'comprar' | 'vender' | 'mantener';
  reason: string;
  horizonWeeks: number;
  risks: string[];
  reliability: 'confirmado' | 'probable' | 'posible';
}

interface Summary {
  id: number;
  period: Period;
  periodStart: string;
  periodEnd: string;
  createdAt: string;
  data: {
    enoughHistory: boolean;
    windowDays: number;
    market: { up: SummaryMover[]; down: SummaryMover[] };
    collection: { up: SummaryMover[]; down: SummaryMover[] };
    collectionValue: {
      reviewsInPeriod: number;
      fromCents: number | null;
      toCents: number | null;
      changeCents: number | null;
    };
    risingCommander: Array<{ name: string; fromRank: number; toRank: number; gained: number }>;
    archetypes: Array<{ archetype: string; format: string; share: number; change: number | null }>;
  };
  narrative: {
    text: string;
    recommendations: Recommendation[];
    unverifiedNumbers: string[];
    costCents: number | null;
  } | null;
}

interface Estimate {
  configured: boolean;
  model: string;
  spentCents: number;
  limitCents: number;
  remainingCents: number;
  estimatedCents: number;
}

const PERIOD_LABEL: Record<Period, string> = {
  week: 'Semana',
  month: 'Mes',
  half_year: 'Medio año',
};

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

function pct(bp: number): string {
  return `${bp >= 0 ? '+' : '−'}${(Math.abs(bp) / 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} %`;
}

function day(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('es-ES');
}

function MoverList({ title, items }: { title: string; items: SummaryMover[] }) {
  return (
    <div>
      <h3>{title}</h3>
      {items.length === 0 ? (
        <p className="muted">Nada que destacar.</p>
      ) : (
        <ol className="summary-list">
          {items.map((m) => (
            <li key={`${m.cardId}-${m.finish}`}>
              <strong>{m.name}</strong> <span className="muted">{m.setCode.toUpperCase()}</span> ·{' '}
              {formatMoney(m.fromCents)} → {formatMoney(m.toCents)}{' '}
              <span className={m.changeBasisPoints < 0 ? 'down-text' : 'up-text'}>
                {pct(m.changeBasisPoints)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function SummaryView({
  summary,
  onUpdated,
}: {
  summary: Summary;
  onUpdated: (s: Summary) => void;
}) {
  const mode = useAiMode();
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = summary.data;

  const reload = () => {
    json<{ summary: Summary }>(`/api/summaries/${summary.id}`)
      .then((r) => onUpdated(r.summary))
      .catch((e: Error) => setError(e.message));
  };

  useEffect(() => {
    json<{ analysisEstimate: Estimate }>(`/api/summaries/${summary.id}`)
      .then((r) => setEstimate(r.analysisEstimate))
      .catch(() => setEstimate(null));
  }, [summary.id]);

  const analyze = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await json<{ summary: Summary }>(`/api/summaries/${summary.id}/analysis`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      onUpdated(r.summary);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const blocked = !estimate?.configured || estimate.estimatedCents > estimate.remainingCents;

  return (
    <div className="summary">
      {!d.enoughHistory && (
        <p className="message">
          Aún no hay historial de precios de {d.windowDays} días: las variaciones aparecerán cuando
          lo haya.
        </p>
      )}
      <div className="metrics">
        <MetricCard
          label="Valor de la colección (Cardmarket)"
          value={d.collectionValue.toCents === null ? '—' : formatMoney(d.collectionValue.toCents)}
          change={
            d.collectionValue.changeCents === null
              ? undefined
              : `${d.collectionValue.changeCents >= 0 ? '+' : '−'}${formatMoney(Math.abs(d.collectionValue.changeCents))}`
          }
          hint={`${d.collectionValue.reviewsInPeriod} revisiones en el periodo`}
        />
      </div>
      <div className="summary-grid">
        <MoverList title="Mercado: suben" items={d.market.up} />
        <MoverList title="Mercado: bajan" items={d.market.down} />
        <MoverList title="Tu colección: suben" items={d.collection.up} />
        <MoverList title="Tu colección: bajan" items={d.collection.down} />
      </div>
      {d.risingCommander.length > 0 && (
        <>
          <h3>Cartas que suben en Commander</h3>
          <ol className="summary-list">
            {d.risingCommander.map((c) => (
              <li key={c.name}>
                {c.name} · rango {c.fromRank.toLocaleString('es-ES')} →{' '}
                {c.toRank.toLocaleString('es-ES')}
              </li>
            ))}
          </ol>
        </>
      )}
      {d.archetypes.length > 0 && (
        <>
          <h3>Arquetipos</h3>
          <ul className="summary-list">
            {d.archetypes.map((a) => (
              <li key={`${a.format}-${a.archetype}`}>
                {a.archetype} ({a.format}) ·{' '}
                {(a.share * 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} %
              </li>
            ))}
          </ul>
        </>
      )}

      <section className="analysis">
        <h3>Análisis redactado por Claude</h3>
        <p className="disclaimer">
          No es asesoramiento financiero. Son lecturas de los datos con incertidumbre; decide tú.
        </p>
        {summary.narrative ? (
          <>
            <p className="narrative">{summary.narrative.text}</p>
            {summary.narrative.unverifiedNumbers.length > 0 && (
              <p className="message error">
                Cifras del texto que no salen de los datos (ignóralas):{' '}
                {summary.narrative.unverifiedNumbers.join(', ')}
              </p>
            )}
            {summary.narrative.recommendations.length > 0 && (
              <ul className="hypotheses">
                {summary.narrative.recommendations.map((r) => (
                  <li key={r.cardId}>
                    <span className={`reliability ${r.reliability}`}>
                      {r.reliability.toUpperCase()}
                    </span>{' '}
                    <strong>
                      {r.action} {r.name}
                    </strong>{' '}
                    a {r.horizonWeeks} semanas. {r.reason}
                    {r.risks.length > 0 && (
                      <span className="muted"> Riesgos: {r.risks.join('; ')}.</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p className="hint">
              Las recomendaciones se guardan para medir después si acertaron.
              {summary.narrative.costCents !== null
                ? ` Coste: ${formatMoney(summary.narrative.costCents)}.`
                : ''}
            </p>
          </>
        ) : (
          <>
            {mode === 'claude' && (
              <ClaudeHandoff
                instruction={summaryInstruction({
                  id: summary.id,
                  period: `${PERIOD_LABEL[summary.period]} ${summary.periodStart} – ${summary.periodEnd}`,
                })}
                label="Redactar análisis en Claude"
                onRefresh={reload}
              />
            )}
            {mode === 'api' && (
              <>
                {estimate && (
                  <p className="muted">
                    {estimate.configured
                      ? `Coste estimado: ${estimate.estimatedCents < 1 ? '< 0,01 €' : formatMoney(estimate.estimatedCents)} con ${estimate.model}. Este mes llevas ${formatMoney(estimate.spentCents)} de ${formatMoney(estimate.limitCents)}.`
                      : 'La IA no está configurada: añade ANTHROPIC_API_KEY al archivo .env del servidor.'}
                  </p>
                )}
                <button type="button" onClick={analyze} disabled={busy || blocked}>
                  {busy ? 'Redactando…' : 'Redactar análisis'}
                </button>
              </>
            )}
          </>
        )}
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}

export function Summaries() {
  const [summaries, setSummaries] = useState<Summary[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await json<{ summaries: Summary[] }>('/api/summaries');
      setSummaries(r.summaries);
      setSelected((s) => s ?? r.summaries[0]?.id ?? null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const create = async (period: Period) => {
    const r = await json<{ summary: Summary }>('/api/summaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ period }),
    });
    setSelected(r.summary.id);
    await load();
  };

  const current = summaries?.find((s) => s.id === selected) ?? null;

  return (
    <div className="summaries">
      <section className="panel" aria-label="Resúmenes">
        <p className="muted">
          Las cifras semanales y mensuales se calculan solas al abrir esta sección, sin IA ni
          descargas. Usan los precios ya guardados: actualiza los precios antes si quieres datos de
          hoy.
        </p>
        <div className="actions">
          <label className="field">
            Resumen
            <select value={selected ?? ''} onChange={(e) => setSelected(Number(e.target.value))}>
              {(summaries ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {PERIOD_LABEL[s.period]} · {day(s.periodStart)} – {day(s.periodEnd)}
                  {s.narrative ? ' · con análisis' : ''}
                </option>
              ))}
            </select>
          </label>
          {(['week', 'month', 'half_year'] as const).map((p) => (
            <button key={p} type="button" className="ghost" onClick={() => create(p)}>
              Nuevo: {PERIOD_LABEL[p].toLowerCase()}
            </button>
          ))}
        </div>
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
      </section>
      {!summaries && !error && <Skeleton lines={5} />}
      {summaries && summaries.length === 0 && <EmptyState title="Sin resúmenes" />}
      {current && (
        <section className="panel" aria-label="Detalle del resumen">
          <SummaryView
            key={current.id}
            summary={current}
            onUpdated={(s) =>
              setSummaries((list) => (list ?? []).map((x) => (x.id === s.id ? s : x)))
            }
          />
        </section>
      )}
    </div>
  );
}
