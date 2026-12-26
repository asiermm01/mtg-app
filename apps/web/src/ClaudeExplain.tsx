import { explainInstruction } from '@mtg/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClaudeHandoff } from './claude';

// Botón «Explicar» (APP-25): el servidor ejecuta Claude Code en este ordenador con el plan del usuario.
// Aquí se muestra el progreso; si no se puede, queda la opción de copiar la instrucción a mano.

interface Run {
  id: number;
  cardId: string;
  finish: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  step: string;
  startedAt: string;
  error: string | null;
}

interface Target {
  cardId: string;
  finish: string;
  name: string;
  setCode: string;
  changeBasisPoints: number;
  anomaly: { reasons: string[] } | null;
}

const POLL_MS = 1500;

async function request(url: string, init?: RequestInit): Promise<Run | null> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as { run?: Run | null; error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data.run ?? null;
}

export function ClaudeExplain({
  target,
  windowDays,
  hasPast,
  onSaved,
}: {
  target: Target;
  windowDays: number;
  /** null mientras se comprueba si ya hay explicaciones guardadas. */
  hasPast: boolean | null;
  onSaved: () => void;
}) {
  const [run, setRun] = useState<Run | null>(null);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const autoStarted = useRef(false);
  const running = run?.status === 'running';

  const start = useCallback(async () => {
    setError(null);
    try {
      setRun(
        await request('/api/explain-runs', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            cardId: target.cardId,
            finish: target.finish,
            windowDays,
            changeBasisPoints: target.changeBasisPoints,
          }),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }, [target, windowDays]);

  // Si esta carta ya se estaba explicando (panel cerrado y vuelto a abrir), se retoma su progreso.
  useEffect(() => {
    request('/api/explain-runs/current')
      .then((r) => {
        if (r?.status === 'running' && r.cardId === target.cardId && r.finish === target.finish)
          setRun(r);
      })
      .catch(() => {})
      .finally(() => setChecked(true));
  }, [target]);

  // «Explicar» ya es la orden directa: empieza solo, salvo si hay algo que ver antes de gastar una consulta.
  useEffect(() => {
    if (!checked || hasPast !== false || target.anomaly || run || autoStarted.current) return;
    autoStarted.current = true;
    void start();
  }, [checked, hasPast, target, run, start]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      setNow(Date.now());
      request('/api/explain-runs/current')
        .then((r) => {
          setError(null);
          setRun(r);
          if (r?.status === 'done') onSaved();
          if (!r) setError('El servidor se ha reiniciado y el análisis se ha perdido.');
        })
        .catch((e: Error) => setError(e.message));
    }, POLL_MS);
    return () => clearInterval(t);
  }, [running, onSaved]);

  const cancel = () => {
    request('/api/explain-runs/current', { method: 'DELETE' })
      .then(setRun)
      .catch((e: Error) => setError(e.message));
  };

  const failed = error ?? run?.error ?? null;
  const seconds = run ? Math.max(0, Math.round((now - Date.parse(run.startedAt)) / 1000)) : 0;

  return (
    <div className="claude-explain">
      {target.anomaly && (
        <div className="anomaly-note" role="note">
          <strong>Posible precio anómalo</strong>
          <ul>
            {target.anomaly.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p>Quizá no haga falta gastar una consulta de tu plan.</p>
        </div>
      )}
      {running ? (
        <div className="explain-progress">
          <span className="spinner" aria-hidden="true" />
          <span role="status">{run.step}</span>
          <span className="muted">{seconds} s</span>
          <button type="button" className="ghost" onClick={cancel}>
            Cancelar
          </button>
        </div>
      ) : (
        <div className="actions">
          <button type="button" onClick={start} disabled={!checked || hasPast === null}>
            {hasPast ? 'Volver a explicar' : target.anomaly ? 'Explicar igualmente' : 'Explicar'}
          </button>
          {run?.status === 'cancelled' && <span className="muted">Análisis cancelado.</span>}
        </div>
      )}
      {failed && (
        <p className="message error" role="alert">
          {failed}
        </p>
      )}
      {!running && (
        <details open={failed !== null}>
          <summary>Hacerlo a mano en la app de Claude</summary>
          <ClaudeHandoff
            instruction={explainInstruction({ ...target, windowDays })}
            label="Copiar instrucción"
            onRefresh={onSaved}
          />
        </details>
      )}
    </div>
  );
}
