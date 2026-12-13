import { formatMoney } from '@mtg/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  type AiMode,
  ClaudeHandoff,
  chatInstruction,
  scenarioInstruction,
  useAiMode,
} from './claude';
import { postStream } from './sse';
import { EmptyState } from './ui';

// Ficción › Chat y escenarios (F4, APP-17). Solo por orden directa, con coste previo (D3).

interface Message {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  toolsUsed: Array<{ name: string; input: Record<string, unknown> }>;
  costCents: number | null;
}

interface Estimate {
  configured: boolean;
  model: string;
  spentCents: number;
  limitCents: number;
  chatCents: number;
  scenarioCents: number;
}

interface ScenarioCard {
  name: string;
  direction: 'up' | 'down';
  reason: string;
  reliability: 'confirmado' | 'probable' | 'posible';
  query: string;
  cardmarketCents: number | null;
}

interface Scenario {
  id: number;
  input: string;
  interpretation: string;
  queries: string[];
  cards: ScenarioCard[];
  discarded: Array<{ name: string; why: string }>;
  costCents: number | null;
}

const TOOL_LABEL: Record<string, string> = {
  get_collection: 'tu colección',
  get_card_prices: 'precios',
  get_simulations: 'simulaciones y predicciones',
  search_scryfall: 'búsqueda en Scryfall',
  submit_scenario: 'resultado',
};

function toolText(t: { name: string; input: Record<string, unknown> }): string {
  const arg = (t.input.query ?? t.input.name) as string | undefined;
  return `${TOOL_LABEL[t.name] ?? t.name}${arg ? ` («${arg}»)` : ''}`;
}

const cost = (c: number) => (c < 1 ? '< 0,01 €' : formatMoney(c));

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

function EstimateLine({ e, kind }: { e: Estimate | null; kind: 'chat' | 'scenario' }) {
  if (!e) return null;
  return (
    <p className="hint">
      {e.configured
        ? `Coste estimado por ${kind === 'chat' ? 'mensaje' : 'escenario'}: ${cost(kind === 'chat' ? e.chatCents : e.scenarioCents)} con ${e.model}. Este mes llevas ${formatMoney(e.spentCents)} de ${formatMoney(e.limitCents)}.`
        : 'La IA no está configurada: añade ANTHROPIC_API_KEY al archivo .env del servidor.'}
    </p>
  );
}

function ChatPanel({
  estimate,
  refreshEstimate,
}: {
  estimate: Estimate | null;
  refreshEstimate: () => void;
}) {
  const [threads, setThreads] = useState<Array<{ id: number; title: string | null }>>([]);
  const [threadId, setThreadId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [streaming, setStreaming] = useState<{ text: string; tools: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadThreads = useCallback(() => {
    json<{ threads: Array<{ id: number; title: string | null }> }>('/api/chat/threads')
      .then((r) => setThreads(r.threads))
      .catch(() => setThreads([]));
  }, []);

  useEffect(() => {
    loadThreads();
  }, [loadThreads]);

  useEffect(() => {
    if (threadId === null) {
      setMessages([]);
      return;
    }
    json<{ messages: Message[] }>(`/api/chat/threads/${threadId}`)
      .then((r) => setMessages(r.messages))
      .catch((e: Error) => setError(e.message));
  }, [threadId]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || streaming) return;
    setError(null);
    const sent = text;
    setText('');
    setMessages((m) => [
      ...m,
      { id: -1, role: 'user', content: sent, toolsUsed: [], costCents: null },
    ]);
    setStreaming({ text: '', tools: [] });
    try {
      const r = (await postStream(
        '/api/chat/messages',
        { threadId, text: sent, confirm: true },
        {
          text: (t) => setStreaming((s) => (s ? { ...s, text: s.text + t } : s)),
          tool: (t) => setStreaming((s) => (s ? { ...s, tools: [...s.tools, toolText(t)] } : s)),
        },
      )) as { threadId: number };
      setThreadId(r.threadId);
      const full = await json<{ messages: Message[] }>(`/api/chat/threads/${r.threadId}`);
      setMessages(full.messages);
      loadThreads();
      refreshEstimate();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setStreaming(null);
    }
  };

  const toSimulation = (m: Message) => {
    try {
      localStorage.setItem('mtg-sim-prefill', JSON.stringify({ reason: m.content.slice(0, 280) }));
    } catch {
      // Sin almacenamiento: se abre la sección sin rellenar.
    }
    window.location.hash = '#/ficcion/simulaciones';
  };

  const remove = async () => {
    if (threadId === null || !window.confirm('¿Borrar esta conversación?')) return;
    await json(`/api/chat/threads/${threadId}?confirm=true`, { method: 'DELETE' });
    setThreadId(null);
    loadThreads();
  };

  return (
    <section className="panel" aria-label="Chat">
      <div className="actions">
        <label className="field">
          Conversación
          <select
            value={threadId ?? ''}
            onChange={(e) => setThreadId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Nueva conversación</option>
            {threads.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title ?? `#${t.id}`}
              </option>
            ))}
          </select>
        </label>
        {threadId !== null && (
          <button type="button" className="ghost" onClick={remove}>
            Borrar conversación
          </button>
        )}
      </div>
      <div className="chat-log" aria-live="polite">
        {messages.length === 0 && !streaming && (
          <EmptyState title="Pregunta por un nicho del mercado">
            Por ejemplo: «¿Qué cartas de mi colección han subido más y por qué?» o «¿Merece la pena
            especular con tierras de la lista reservada?». El analista separa datos de opinión y te
            lleva la contraria si los datos no te dan la razón.
          </EmptyState>
        )}
        {messages.map((m) => (
          <article key={m.id === -1 ? `p-${m.content}` : m.id} className={`msg ${m.role}`}>
            <p className="msg-text">{m.content}</p>
            {m.role === 'assistant' && (
              <div className="msg-meta">
                <span className="hint">
                  Herramientas:{' '}
                  {m.toolsUsed.length ? m.toolsUsed.map(toolText).join(', ') : 'ninguna'}
                  {m.costCents !== null ? ` · coste ${cost(m.costCents)}` : ''}
                </span>
                <button type="button" className="ghost small" onClick={() => toSimulation(m)}>
                  Convertir en simulación
                </button>
              </div>
            )}
          </article>
        ))}
        {streaming && (
          <article className="msg assistant">
            <p className="msg-text">{streaming.text || 'Pensando…'}</p>
            <span className="hint">
              Herramientas: {streaming.tools.length ? streaming.tools.join(', ') : '…'}
            </span>
          </article>
        )}
      </div>
      <form className="chat-form" onSubmit={send}>
        <label className="field">
          <span className="visually-hidden">Mensaje</span>
          <textarea
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Escribe tu pregunta"
          />
        </label>
        <button
          type="submit"
          disabled={!text.trim() || Boolean(streaming) || !estimate?.configured}
        >
          {streaming ? 'Respondiendo…' : 'Enviar'}
        </button>
      </form>
      <EstimateLine e={estimate} kind="chat" />
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function ScenarioPanel({
  estimate,
  refreshEstimate,
  mode,
}: {
  estimate: Estimate | null;
  refreshEstimate: () => void;
  mode: AiMode;
}) {
  const [text, setText] = useState('');
  const [list, setList] = useState<Array<{ id: number; input: string }>>([]);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [progress, setProgress] = useState<string[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadList = useCallback(() => {
    json<{ scenarios: Array<{ id: number; input: string }> }>('/api/scenarios')
      .then((r) => setList(r.scenarios))
      .catch(() => setList([]));
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const run = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setProgress([]);
    try {
      const r = (await postStream(
        '/api/scenarios',
        { text, confirm: true },
        { tool: (t) => setProgress((p) => [...(p ?? []), toolText(t)]) },
      )) as {
        scenario: Scenario;
      };
      setScenario(r.scenario);
      setText('');
      loadList();
      refreshEstimate();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setProgress(null);
    }
  };

  const open = async (id: number) =>
    setScenario((await json<{ scenario: Scenario }>(`/api/scenarios/${id}`)).scenario);

  const openLatest = async () => {
    const r = await json<{ scenarios: Array<{ id: number; input: string }> }>('/api/scenarios');
    setList(r.scenarios);
    if (r.scenarios[0]) await open(r.scenarios[0].id);
    else setMessage('Aún no hay escenarios guardados.');
  };

  const toPredictions = async () => {
    if (!scenario) return;
    const r = await json<{ created: number }>(`/api/scenarios/${scenario.id}/predictions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ horizonWeeks: 6 }),
    });
    setMessage(
      `${r.created} predicciones creadas a 6 semanas. Las verás en Especulación cuando venzan.`,
    );
  };

  return (
    <section className="panel" aria-label="Escenarios">
      <form onSubmit={run}>
        <label className="field">
          Describe un escenario
          <textarea
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="p. ej. Prohíben Sol Ring en Commander / Reimprimen las fetchlands en la próxima colección"
          />
        </label>
        <div className="actions">
          {mode === 'api' && (
            <button
              type="submit"
              disabled={!text.trim() || progress !== null || !estimate?.configured}
            >
              {progress ? 'Analizando…' : 'Analizar escenario'}
            </button>
          )}
          {list.length > 0 && (
            <label className="field">
              Escenarios guardados
              <select
                defaultValue=""
                onChange={(e) => e.target.value && open(Number(e.target.value))}
              >
                <option value="">Elegir…</option>
                {list.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.input.slice(0, 70)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </form>
      {mode === 'claude' ? (
        <ClaudeHandoff
          instruction={scenarioInstruction(text)}
          label="Analizar escenario en Claude"
          onRefresh={openLatest}
          refreshLabel="Ya está: ver el último escenario"
        />
      ) : (
        <EstimateLine e={estimate} kind="scenario" />
      )}
      {progress && <p className="hint">Usando: {progress.length ? progress.join(', ') : '…'}</p>}
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
      {scenario && (
        <div className="scenario">
          <h3>{scenario.input}</h3>
          <p className="muted">Interpretación: {scenario.interpretation}</p>
          <p className="hint">
            Búsquedas de Scryfall:{' '}
            {scenario.queries.length ? scenario.queries.map((q) => `«${q}»`).join(', ') : 'ninguna'}
          </p>
          {scenario.cards.length === 0 ? (
            <EmptyState title="Ninguna carta con evidencia suficiente" />
          ) : (
            <div className="table-scroll">
              <table className="changes">
                <thead>
                  <tr>
                    <th scope="col">Carta</th>
                    <th scope="col">Precio esperado</th>
                    <th scope="col">Motivo</th>
                    <th scope="col">Fiabilidad</th>
                    <th scope="col">Búsqueda</th>
                    <th scope="col" className="num">
                      Precio actual
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {scenario.cards.map((c) => (
                    <tr key={`${c.name}-${c.direction}`}>
                      <td>{c.name}</td>
                      <td className={c.direction === 'up' ? 'up' : 'down'}>
                        {c.direction === 'up' ? 'Sube' : 'Baja'}
                      </td>
                      <td>{c.reason}</td>
                      <td>
                        <span className={`reliability ${c.reliability}`}>
                          {c.reliability.toUpperCase()}
                        </span>
                      </td>
                      <td>
                        <code>{c.query}</code>
                      </td>
                      <td className="num">
                        {c.cardmarketCents === null ? '—' : formatMoney(c.cardmarketCents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {scenario.discarded.length > 0 && (
            <p className="hint">
              Descartadas por falta de evidencia:{' '}
              {scenario.discarded.map((d) => `${d.name} (${d.why})`).join('; ')}.
            </p>
          )}
          {scenario.cards.length > 0 && (
            <button type="button" className="ghost" onClick={toPredictions}>
              Convertir en predicciones para medir su acierto
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function ClaudeChatPanel() {
  const [text, setText] = useState('');
  return (
    <section className="panel" aria-label="Chat en Claude">
      <p>
        Conversa directamente en la app de Claude: con el conector mtg-app consulta tu colección,
        precios, variaciones y simulaciones, y puede guardar escenarios, predicciones o simulaciones
        cuando se lo pidas.
      </p>
      <label className="field">
        Pregunta (opcional)
        <textarea
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="p. ej. ¿Qué cartas de mi colección han subido más este mes y cuáles vendería?"
        />
      </label>
      <ClaudeHandoff instruction={chatInstruction(text)} label="Preguntar en Claude" />
    </section>
  );
}

export function Chat() {
  const mode = useAiMode();
  const [tab, setTab] = useState<'chat' | 'scenarios'>('chat');
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const refreshEstimate = useCallback(() => {
    if (mode !== 'api') return;
    json<Estimate>('/api/chat/estimate')
      .then(setEstimate)
      .catch(() => setEstimate(null));
  }, [mode]);
  useEffect(() => {
    refreshEstimate();
  }, [refreshEstimate]);

  return (
    <div className="chat">
      <div className="view-switch">
        <button type="button" aria-pressed={tab === 'chat'} onClick={() => setTab('chat')}>
          Chat
        </button>
        <button
          type="button"
          aria-pressed={tab === 'scenarios'}
          onClick={() => setTab('scenarios')}
        >
          Escenarios
        </button>
      </div>
      {mode === null ? null : tab === 'chat' ? (
        mode === 'claude' ? (
          <ClaudeChatPanel />
        ) : (
          <ChatPanel estimate={estimate} refreshEstimate={refreshEstimate} />
        )
      ) : (
        <ScenarioPanel estimate={estimate} refreshEstimate={refreshEstimate} mode={mode} />
      )}
      <p className="hint">Análisis con incertidumbre, no asesoramiento financiero.</p>
    </div>
  );
}
