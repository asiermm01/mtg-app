import { formatMoney } from '@mtg/shared';
import { useCallback, useEffect, useState } from 'react';
import { EmptyState, MetricCard, Skeleton } from './ui';

// Ficción › Cajas de sobres (F5, APP-22). Valor esperado y simulación Monte Carlo con la configuración
// de sobres de MTGJSON, precios netos y supuestos visibles. La descarga solo ocurre al pulsar (D9).

interface Assumptions {
  minSaleCents: number;
  bulkCardCents: number;
  listDiscountBp: number;
  platformId: string;
  boxes: number;
  seed: number;
}
interface Box {
  id: number;
  setCode: string;
  setName: string | null;
  releaseYear: number | null;
  boosterName: string;
  name: string;
  packsPerBox: number;
  priceCents: number | null;
  priceSource: string | null;
  priceDate: string | null;
  priceHistory: Array<{ date: string; priceCents: number; source: string }>;
  configReady: boolean;
}
interface Booster {
  set_code: string;
  booster_name: string;
  downloaded_at: string;
  data_date: string | null;
  set_name: string | null;
}
interface Estimate {
  id: number;
  name: string;
  createdAt: string;
  horizonWeeks: number;
  dueAt: string;
  boxPriceCents: number;
  evCents: number;
  pProfit: number;
  resolvedAt: string | null;
  outcomeEvCents: number | null;
  outcomePriceCents: number | null;
  hit: boolean | null;
}
interface State {
  boxes: Box[];
  boosters: Booster[];
  estimates: Estimate[];
  assumptions: Assumptions;
  defaultPacks: Record<string, number>;
}
interface Report {
  box: Box;
  assumptions: Assumptions;
  evPackCents: number;
  evBoxCents: number;
  simulation: {
    boxes: number;
    meanCents: number;
    p10Cents: number;
    medianCents: number;
    p90Cents: number;
    pProfit: number | null;
    ms: number;
  };
  evToPrice: number | null;
  unpricedShare: number;
  topCards: Array<{
    name: string;
    setCode: string;
    finish: string;
    refCents: number | null;
    perBox: number;
    contributionCents: number;
  }>;
  dataDate: string | null;
  warnings: string[];
}
interface Rank {
  boxId: number;
  name: string;
  boosterName: string;
  releaseYear: number | null;
  priceCents: number;
  evBoxCents: number;
  medianCents: number;
  pProfit: number;
  evToPrice: number;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Error ${res.status}`);
  return body;
}
const post = <T,>(url: string, body: unknown) =>
  json<T>(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const eur = (c: number | null) => (c === null ? '—' : formatMoney(c));
const pct = (p: number | null) => (p === null ? '—' : `${Math.round(p * 100)} %`);
const toCents = (v: string) => Math.round(Number(v.replace(',', '.')) * 100);
const fromCents = (c: number) => (c / 100).toFixed(2).replace('.', ',');
const day = (iso: string) => new Date(iso).toLocaleDateString('es-ES');
const query = (a: Assumptions) =>
  new URLSearchParams({
    minSaleCents: String(a.minSaleCents),
    bulkCardCents: String(a.bulkCardCents),
    listDiscountBp: String(a.listDiscountBp),
    boxes: String(a.boxes),
  }).toString();

function Download({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const run = () => {
    setBusy(true);
    setMsg(null);
    post<{ setCode: string; boosters: string[]; unmatched: number }>('/api/sealed/boosters', {
      setCode: code,
    })
      .then((r) => {
        setMsg(
          `${r.setCode.toUpperCase()}: ${r.boosters.join(', ')}${r.unmatched ? ` · ${r.unmatched} cartas no están en el catálogo local` : ''}.`,
        );
        setCode('');
        onDone();
      })
      .catch((e: Error) => setMsg(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="actions">
      <label className="field">
        Código de edición
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="p. ej. FDN"
          maxLength={6}
        />
      </label>
      <button type="button" onClick={run} disabled={busy || code.trim().length < 2}>
        {busy ? 'Descargando…' : 'Descargar configuración de sobres'}
      </button>
      {msg && (
        <p className="message" role="status">
          {msg}
        </p>
      )}
    </div>
  );
}

function BoxForm({ s, onDone }: { s: State; onDone: () => void }) {
  const [pair, setPair] = useState('');
  const [packs, setPacks] = useState('');
  const [price, setPrice] = useState('');
  const [source, setSource] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [setCode, boosterName] = pair.split('|');
  const existing = s.boxes.find((b) => b.setCode === setCode && b.boosterName === boosterName);

  const choose = (v: string) => {
    setPair(v);
    const [sc, bn] = v.split('|');
    const ex = s.boxes.find((b) => b.setCode === sc && b.boosterName === bn);
    setPacks(String(ex?.packsPerBox ?? s.defaultPacks[bn ?? ''] ?? 36));
  };
  const save = () => {
    const body: Record<string, unknown> = { setCode, boosterName, packsPerBox: Number(packs) };
    if (price.trim()) {
      body.priceCents = toCents(price);
      body.priceSource = source;
    }
    post('/api/sealed/boxes', body)
      .then(() => {
        setMsg('Caja guardada.');
        setPrice('');
        onDone();
      })
      .catch((e: Error) => setMsg(e.message));
  };
  if (s.boosters.length === 0) return null;
  return (
    <div className="form-grid">
      <label className="field">
        Sobre
        <select value={pair} onChange={(e) => choose(e.target.value)}>
          <option value="">Elegir…</option>
          {s.boosters.map((b) => (
            <option
              key={`${b.set_code}|${b.booster_name}`}
              value={`${b.set_code}|${b.booster_name}`}
            >
              {b.set_code.toUpperCase()} {b.set_name ? `· ${b.set_name}` : ''} · {b.booster_name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Sobres por caja
        <input type="number" min={1} value={packs} onChange={(e) => setPacks(e.target.value)} />
      </label>
      <label className="field">
        Precio de la caja (€){existing?.priceCents ? ` · ahora ${eur(existing.priceCents)}` : ''}
        <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
      </label>
      <label className="field">
        Fuente del precio
        <input
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="Tienda, Cardmarket…"
        />
      </label>
      <div className="actions">
        <button type="button" onClick={save} disabled={!pair || !packs}>
          Guardar caja
        </button>
        {msg && (
          <p className="message" role="status">
            {msg}
          </p>
        )}
      </div>
    </div>
  );
}

function AssumptionsForm({ a, onChange }: { a: Assumptions; onChange: (a: Assumptions) => void }) {
  const persist = (patch: Record<string, number>) =>
    fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => undefined);
  return (
    <details className="panel sell-settings">
      <summary>Supuestos (editables)</summary>
      <div className="form-grid">
        <label className="field">
          Vendo sueltas desde (€)
          <input
            inputMode="decimal"
            defaultValue={fromCents(a.minSaleCents)}
            onBlur={(e) => {
              const c = toCents(e.target.value);
              if (Number.isInteger(c) && c >= 0 && c !== a.minSaleCents) {
                onChange({ ...a, minSaleCents: c });
                persist({ sealedMinSaleCents: c });
              }
            }}
          />
        </label>
        <label className="field">
          Valor de cada carta de bulk (€)
          <input
            inputMode="decimal"
            defaultValue={fromCents(a.bulkCardCents)}
            onBlur={(e) => {
              const c = toCents(e.target.value);
              if (Number.isInteger(c) && c >= 0 && c !== a.bulkCardCents) {
                onChange({ ...a, bulkCardCents: c });
                persist({ sealedBulkCardCents: c });
              }
            }}
          />
        </label>
        <label className="field">
          Vendo por debajo de la referencia (%)
          <input
            inputMode="decimal"
            defaultValue={String(a.listDiscountBp / 100).replace('.', ',')}
            onBlur={(e) => {
              const bp = toCents(e.target.value);
              if (Number.isInteger(bp) && bp >= 0 && bp !== a.listDiscountBp) {
                onChange({ ...a, listDiscountBp: bp });
                persist({ sellListDiscountBp: bp });
              }
            }}
          />
        </label>
        <label className="field">
          Cajas simuladas
          <input
            type="number"
            min={100}
            max={50000}
            defaultValue={a.boxes}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (Number.isInteger(n) && n >= 100 && n <= 50_000 && n !== a.boxes)
                onChange({ ...a, boxes: n });
            }}
          />
        </label>
      </div>
      <p className="hint">
        Valor de cada carta: precio de referencia (Cardmarket o media de plataformas) menos el
        descuento, y después las tarifas de Cardmarket del comparador. Las cartas por debajo del
        umbral, o sin precio guardado (la app solo guarda precios de 1 € o más), cuentan como bulk.
        Simulación con semilla fija: mismos datos, mismo resultado.
      </p>
    </details>
  );
}

function ReportView({ id, a, onSaved }: { id: number; a: Assumptions; onSaved: () => void }) {
  const [r, setR] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [horizon, setHorizon] = useState('12');
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    setR(null);
    setError(null);
    json<Report>(`/api/sealed/boxes/${id}?${query(a)}`)
      .then(setR)
      .catch((e: Error) => setError(e.message));
  }, [id, a]);

  if (error)
    return (
      <p className="message error" role="alert">
        {error}
      </p>
    );
  if (!r) return <Skeleton lines={5} />;
  const s = r.simulation;
  const save = () =>
    post(`/api/sealed/boxes/${id}/estimates`, { horizonWeeks: Number(horizon), ...a })
      .then(() => {
        setMsg(`Estimación guardada: se comprobará en ${horizon} semanas.`);
        onSaved();
      })
      .catch((e: Error) => setMsg(e.message));

  return (
    <section className="panel" aria-label={`Ficha de ${r.box.name}`}>
      <h3>
        {r.box.name} <span className="muted">· {r.box.packsPerBox} sobres</span>
      </h3>
      <div className="metrics">
        <MetricCard
          label="Precio de la caja"
          value={eur(r.box.priceCents)}
          hint={
            r.box.priceSource
              ? `${r.box.priceSource} · ${day(r.box.priceDate ?? '')}`
              : 'Sin precio'
          }
        />
        <MetricCard
          label="Valor esperado neto"
          value={eur(r.evBoxCents)}
          hint={`${eur(r.evPackCents)} por sobre${r.evToPrice ? ` · ${Math.round(r.evToPrice * 100)} % del precio` : ''} · media simulada ${eur(s.meanCents)}`}
        />
        <MetricCard
          label="Probabilidad de beneficio"
          value={pct(s.pProfit)}
          hint={`${s.boxes.toLocaleString('es-ES')} cajas simuladas`}
        />
        <MetricCard
          label="Rango probable"
          value={`${eur(s.p10Cents)} – ${eur(s.p90Cents)}`}
          hint={`Mediana ${eur(s.medianCents)} (P10–P90)`}
        />
      </div>
      {r.warnings.length > 0 && (
        <ul className="warnings">
          {r.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <h4>Cartas que más aportan</h4>
      {r.topCards.length === 0 ? (
        <p className="muted">Ninguna carta supera el umbral de venta con los precios guardados.</p>
      ) : (
        <div className="table-scroll">
          <table className="changes">
            <thead>
              <tr>
                <th>Carta</th>
                <th className="num">Referencia</th>
                <th className="num">Por caja</th>
                <th className="num">Aporta</th>
              </tr>
            </thead>
            <tbody>
              {r.topCards.map((c) => (
                <tr key={`${c.name}${c.setCode}${c.finish}`}>
                  <td>
                    {c.name}
                    <span className="tag">
                      {c.setCode.toUpperCase()} · {c.finish}
                    </span>
                  </td>
                  <td className="num">{eur(c.refCents)}</td>
                  <td className="num">{c.perBox.toLocaleString('es-ES')}</td>
                  <td className="num">{eur(c.contributionCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {r.box.priceHistory.length > 1 && (
        <>
          <h4>Precio de la caja sellada</h4>
          <ul className="diff-list">
            {r.box.priceHistory.map((h) => (
              <li key={h.date}>
                {day(h.date)}: {eur(h.priceCents)} <span className="muted">{h.source}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="actions">
        <label className="field">
          Comprobar en
          <select value={horizon} onChange={(e) => setHorizon(e.target.value)}>
            <option value="2">2 semanas</option>
            <option value="6">6 semanas</option>
            <option value="12">12 semanas</option>
            <option value="26">26 semanas</option>
          </select>
        </label>
        <button type="button" onClick={save} disabled={r.box.priceCents === null}>
          Guardar como predicción
        </button>
      </div>
      {msg && (
        <p className="message" role="status">
          {msg}
        </p>
      )}
      <p className="hint">
        Datos de sobres de MTGJSON{r.dataDate ? ` (${day(r.dataDate)})` : ''}, licencia MIT.
        Simulación en {s.ms} ms. Supuestos: vendo sueltas desde {eur(r.assumptions.minSaleCents)},
        bulk a {eur(r.assumptions.bulkCardCents)} por carta, {r.assumptions.listDiscountBp / 100} %
        por debajo de la referencia, tarifas de Cardmarket. No es asesoramiento financiero.
      </p>
    </section>
  );
}

export function Sealed() {
  const [s, setS] = useState<State | null>(null);
  const [a, setA] = useState<Assumptions | null>(null);
  const [rank, setRank] = useState<Rank[] | null>(null);
  const [type, setType] = useState('');
  const [year, setYear] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    json<State>('/api/sealed')
      .then((r) => {
        setS(r);
        setA((x) => x ?? r.assumptions);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  useEffect(() => {
    if (!a || !s) return;
    const q = new URLSearchParams(query(a));
    if (type) q.set('boosterName', type);
    if (year) q.set('year', year);
    setRank(null);
    json<Rank[]>(`/api/sealed/ranking?${q}`)
      .then(setRank)
      .catch((e: Error) => setError(e.message));
  }, [a, s, type, year]);

  if (error)
    return (
      <p className="message error" role="alert">
        {error}
      </p>
    );
  if (!s || !a) return <Skeleton lines={6} />;
  const types = [...new Set(s.boxes.map((b) => b.boosterName))];
  const years = [
    ...new Set(s.boxes.map((b) => b.releaseYear).filter((y): y is number => y !== null)),
  ].sort();
  const pending = s.boxes.filter((b) => !b.configReady || b.priceCents === null);

  return (
    <div className="sealed-view">
      <section className="panel" aria-label="Datos de sobres y cajas">
        <h3>1. Configuración de sobres</h3>
        <p className="muted">
          Se descarga de MTGJSON solo cuando pulsas el botón: qué hojas tiene cada sobre y con qué
          probabilidad sale cada carta.
        </p>
        <Download onDone={load} />
        <h3>2. Cajas y su precio</h3>
        <p className="muted">
          No hay una fuente abierta fiable del precio del producto sellado: apunta el precio que
          veas y de dónde sale. Cada cambio queda en el historial.
        </p>
        <BoxForm s={s} onDone={load} />
      </section>
      <AssumptionsForm a={a} onChange={setA} />
      <section className="panel" aria-label="Ranking de cajas">
        <h3>Ranking</h3>
        <div className="form-grid">
          <label className="field">
            Tipo de sobre
            <select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">Todos</option>
              {types.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Año
            <select value={year} onChange={(e) => setYear(e.target.value)}>
              <option value="">Todos</option>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
        </div>
        {rank === null ? (
          <Skeleton lines={3} />
        ) : rank.length === 0 ? (
          <EmptyState title="Aún no hay cajas que comparar">
            Descarga la configuración de una edición, guarda su caja con precio y fuente, y
            aparecerá aquí.
          </EmptyState>
        ) : (
          <div className="table-scroll">
            <table className="changes">
              <thead>
                <tr>
                  <th>Caja</th>
                  <th className="num">Precio</th>
                  <th className="num">Valor esperado</th>
                  <th className="num">Mediana</th>
                  <th className="num">P(beneficio)</th>
                  <th className="num">Valor/precio</th>
                </tr>
              </thead>
              <tbody>
                {rank.map((r) => (
                  <tr key={r.boxId} aria-selected={selected === r.boxId}>
                    <td>
                      <button type="button" className="link" onClick={() => setSelected(r.boxId)}>
                        {r.name}
                      </button>
                    </td>
                    <td className="num">{eur(r.priceCents)}</td>
                    <td className="num">{eur(r.evBoxCents)}</td>
                    <td className="num">{eur(r.medianCents)}</td>
                    <td className="num">{pct(r.pProfit)}</td>
                    <td className="num">{Math.round(r.evToPrice * 100)} %</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pending.length > 0 && (
          <p className="hint">
            Fuera del ranking por falta de datos:{' '}
            {pending
              .map((b) => `${b.name} (${!b.configReady ? 'sin configuración' : 'sin precio'})`)
              .join(', ')}
            .
          </p>
        )}
      </section>
      {selected !== null && <ReportView id={selected} a={a} onSaved={load} />}
      {s.estimates.length > 0 && (
        <section className="panel" aria-label="Estimaciones guardadas">
          <h3>Estimaciones guardadas</h3>
          <ul className="listings">
            {s.estimates.map((e) => (
              <li key={e.id} className="listing">
                <strong>{e.name}</strong>
                <span className="tag">
                  {day(e.createdAt)} · caja {eur(e.boxPriceCents)} · valor esperado {eur(e.evCents)}{' '}
                  · P(beneficio) {pct(e.pProfit)} · a {e.horizonWeeks} semanas
                </span>
                <span className="tag">
                  {e.resolvedAt
                    ? `Comprobada el ${day(e.resolvedAt)}: valor ${eur(e.outcomeEvCents)} frente a caja ${eur(e.outcomePriceCents)} · ${e.hit ? 'acierto' : 'fallo'}`
                    : `Se comprueba el ${day(e.dueAt)}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
