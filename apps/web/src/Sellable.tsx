import { formatMoney } from '@mtg/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EmptyState, MetricCard, Skeleton } from './ui';

// Realidad › Cartas vendibles (R9, APP-24). Cálculo local con la colección y los últimos precios:
// sin descargas ni IA. Nada se resta de la colección sin confirmación.

type Finish = 'nonfoil' | 'foil' | 'etched';
type Grouping = 'color' | 'type' | 'set' | 'commander';

interface CopyBase {
  sig: string;
  cardId: string;
  name: string;
  setCode: string;
  setName: string;
  collectorNumber: string;
  finish: Finish;
  language: string;
  condition: string;
  refCents: number | null;
  image: string | null;
  colors: string[];
}
interface PendingCopy extends CopyBase {
  units: number;
}
interface Pending {
  oracleId: string;
  name: string;
  totalUnits: number;
  maxRefCents: number;
  reason: 'new' | 'new_copies';
  previousKept: Record<string, number> | null;
  copies: PendingCopy[];
}
interface Strong extends CopyBase {
  quantity: number;
  suggestedCents: number;
  netUnitCents: number;
  change30Bp: number | null;
  hint: 'sell_soon' | 'can_wait' | null;
}
interface LotUnit {
  sig: string;
  cardId: string;
  name: string;
  setCode: string;
  finish: Finish;
  language: string;
  condition: string;
  quantity: number;
  refCents: number | null;
}
interface Lot {
  key: string;
  title: string;
  units: number;
  refTotalCents: number;
  suggestedCents: number;
  items: LotUnit[];
}
interface Overview {
  settings: { strongMinCents: number; listDiscountBp: number; lotPctBp: number; lotSize: number };
  pending: Pending[];
  strong: Strong[];
  strongTotals: { units: number; refCents: number; netCents: number };
  bulk: LotUnit[];
  bulkTotals: { units: number; refCents: number; suggestedCents: number };
  lots: Lot[];
  grouping: Grouping;
  unlottedUnits: number;
  noSell: Array<{ oracleId: string; name: string }>;
  priceDate: string | null;
}
interface Listing {
  id: number;
  kind: 'single' | 'lot';
  title: string;
  status: 'listed' | 'sold' | 'cancelled';
  platformId: string | null;
  askCents: number | null;
  soldCents: number | null;
  netCents: number | null;
  createdAt: string;
  soldAt: string | null;
  units: number;
  refCents: number;
  items: Array<{
    name: string;
    setCode: string;
    finish: string;
    language: string;
    condition: string;
    quantity: number;
  }>;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Error ${res.status}`);
  return body;
}
const send = (url: string, method: string, body: unknown) =>
  json<Record<string, unknown>>(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const eur = (c: number | null) => (c === null ? '—' : formatMoney(c));
const FINISH: Record<string, string> = { nonfoil: 'Normal', foil: 'Foil', etched: 'Etched' };
const pct = (bp: number) => `${bp > 0 ? '+' : ''}${(bp / 100).toFixed(1).replace('.', ',')} %`;
const toCents = (v: string) => Math.round(Number(v.replace(',', '.')) * 100);
const copyLabel = (c: {
  setCode: string;
  collectorNumber?: string;
  finish: string;
  language: string;
  condition: string;
}) =>
  `${c.setCode.toUpperCase()}${c.collectorNumber ? ` ${c.collectorNumber}` : ''} · ${FINISH[c.finish] ?? c.finish} · ${c.language.toUpperCase()} · ${c.condition}`;
const itemOf = (
  u: { cardId: string; finish: Finish; language: string; condition: string },
  quantity: number,
) => ({
  cardId: u.cardId,
  finish: u.finish,
  language: u.language,
  condition: u.condition,
  quantity,
});

// ---------------------------------------------------------------------------
// Aviso: elige con qué copia quedarte
// ---------------------------------------------------------------------------

function ChoiceCard({ card, onDone }: { card: Pending; onDone: () => void }) {
  const initial = useMemo(() => {
    if (card.previousKept) return { ...card.previousKept };
    const cheapest = [...card.copies].sort((a, b) => (a.refCents ?? 0) - (b.refCents ?? 0))[0];
    return cheapest ? { [cheapest.sig]: 1 } : {};
  }, [card]);
  const [kept, setKept] = useState<Record<string, number>>(initial);
  const [error, setError] = useState<string | null>(null);
  const keptUnits = Object.values(kept).reduce((s, q) => s + q, 0);

  const save = (noSell: boolean) =>
    send(`/api/sellable/choices/${card.oracleId}`, 'PUT', noSell ? { noSell: true } : { kept })
      .then(onDone)
      .catch((e: Error) => setError(e.message));

  return (
    <article className="choice-card">
      <header>
        <h4>{card.name}</h4>
        <span className="muted">
          {card.totalUnits} unidades
          {card.reason === 'new_copies' ? ' · han entrado copias nuevas' : ''}
        </span>
      </header>
      <ul className="choice-copies">
        {card.copies.map((c) => (
          <li key={c.sig}>
            {c.image ? (
              <img src={c.image} alt={`${c.name} (${c.setCode.toUpperCase()})`} loading="lazy" />
            ) : (
              <span className="grid-placeholder" />
            )}
            <span className="copy-meta">
              <strong>{c.setName}</strong>
              <span>{copyLabel(c)}</span>
              <span>
                {eur(c.refCents)} · tienes {c.units}
              </span>
            </span>
            <label className="field keep-qty">
              Me quedo
              <input
                type="number"
                min={0}
                max={c.units}
                value={kept[c.sig] ?? 0}
                onChange={(e) =>
                  setKept((k) => ({
                    ...k,
                    [c.sig]: Math.max(0, Math.min(c.units, Number(e.target.value) || 0)),
                  }))
                }
              />
            </label>
          </li>
        ))}
      </ul>
      <div className="actions">
        <button type="button" onClick={() => save(false)}>
          Guardar: me quedo {keptUnits}, vendo {card.totalUnits - keptUnits}
        </button>
        <button type="button" className="ghost" onClick={() => save(true)}>
          No vender esta carta
        </button>
      </div>
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// Ventas fuertes
// ---------------------------------------------------------------------------

function StrongView({ o, reload }: { o: Overview; reload: () => void }) {
  const [color, setColor] = useState('');
  const [set, setSet] = useState('');
  const [min, setMin] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const rows = o.strong.filter(
    (s) =>
      (!color ||
        (color === 'M'
          ? s.colors.length > 1
          : color === 'C'
            ? s.colors.length === 0
            : s.colors.length === 1 && s.colors[0] === color)) &&
      (!set ||
        s.setCode.toLowerCase().includes(set.toLowerCase()) ||
        s.setName.toLowerCase().includes(set.toLowerCase())) &&
      (!min || (s.refCents ?? 0) >= toCents(min)),
  );

  const copyData = async (s: Strong) => {
    const text = `${s.name} · ${s.setName} (${s.setCode.toUpperCase()} ${s.collectorNumber}) · ${FINISH[s.finish]} · ${s.language.toUpperCase()} · ${s.condition} · ${s.quantity} ud. · ${(s.suggestedCents / 100).toFixed(2).replace('.', ',')} €`;
    try {
      await navigator.clipboard.writeText(text);
      setMessage(`Copiado: ${text}`);
    } catch {
      setMessage(text);
    }
  };

  const publish = (s: Strong) =>
    send('/api/sales', 'POST', {
      kind: 'single',
      title: `${s.name} (${s.setCode.toUpperCase()}, ${FINISH[s.finish]})`,
      platformId: 'cardmarket',
      askCents: s.suggestedCents * s.quantity,
      items: [itemOf(s, s.quantity)],
    })
      .then(() => {
        setMessage(`${s.name} marcada como publicada. La verás en «Publicadas y vendidas».`);
        reload();
      })
      .catch((e: Error) => setMessage(e.message));

  return (
    <>
      {o.pending.length > 0 && (
        <section className="panel choice-warning" aria-label="Elige con qué copia quedarte">
          <h3>Elige con qué copia quedarte ({o.pending.length})</h3>
          <p className="muted">
            Estas cartas repetidas tienen alguna copia de {eur(o.settings.strongMinCents)} o más.
            Marca cuántas conservas de cada copia; el resto pasa a ventas fuertes. No vuelvo a
            preguntar salvo que entren copias nuevas.
          </p>
          <div className="choice-list">
            {o.pending.map((p) => (
              <ChoiceCard key={p.oracleId} card={p} onDone={reload} />
            ))}
          </div>
        </section>
      )}
      <section className="panel" aria-label="Ventas fuertes">
        <div className="form-grid">
          <label className="field">
            Color
            <select value={color} onChange={(e) => setColor(e.target.value)}>
              <option value="">Todos</option>
              <option value="W">Blanco</option>
              <option value="U">Azul</option>
              <option value="B">Negro</option>
              <option value="R">Rojo</option>
              <option value="G">Verde</option>
              <option value="M">Multicolor</option>
              <option value="C">Incoloro</option>
            </select>
          </label>
          <label className="field">
            Edición
            <input value={set} onChange={(e) => setSet(e.target.value)} placeholder="p. ej. MOM" />
          </label>
          <label className="field">
            Precio mínimo (€)
            <input inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
          </label>
        </div>
        {rows.length === 0 ? (
          <EmptyState title="Nada que vender aquí">
            {o.strong.length
              ? 'Ninguna carta cumple los filtros.'
              : `Cuando tengas copias repetidas de ${eur(o.settings.strongMinCents)} o más y elijas cuáles conservar, aparecerán aquí.`}
          </EmptyState>
        ) : (
          <div className="table-scroll">
            <table className="changes sellable">
              <thead>
                <tr>
                  <th>Carta</th>
                  <th className="num">Ud.</th>
                  <th className="num">Referencia</th>
                  <th className="num">Sugerido</th>
                  <th className="num">Neto/ud.</th>
                  <th className="num">30 días</th>
                  <th>
                    <span className="visually-hidden">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.sig}>
                    <td>
                      <strong>{s.name}</strong>
                      <span className="tag">{copyLabel(s)}</span>
                    </td>
                    <td className="num">{s.quantity}</td>
                    <td className="num">{eur(s.refCents)}</td>
                    <td className="num">{eur(s.suggestedCents)}</td>
                    <td className="num">{eur(s.netUnitCents)}</td>
                    <td className="num">
                      {s.change30Bp === null ? '—' : pct(s.change30Bp)}
                      {s.hint && (
                        <span className={`sell-hint ${s.hint}`}>
                          {s.hint === 'sell_soon' ? 'Vende pronto' : 'Puedes esperar'}
                        </span>
                      )}
                    </td>
                    <td className="row-actions">
                      <button type="button" className="ghost small" onClick={() => copyData(s)}>
                        Copiar datos
                      </button>
                      <button type="button" className="ghost small" onClick={() => publish(s)}>
                        Publicada
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="actions">
          <a className="button-link" href="/api/sellable/strong.csv" download>
            Exportar CSV
          </a>
        </div>
        {message && (
          <p className="message" role="status">
            {message}
          </p>
        )}
        <p className="hint">
          Precio de referencia: Cardmarket de esa edición y acabado (o la media de plataformas si
          falta), en estado NM e inglés: ajústalo si tu copia es de otro idioma o estado. Sugerido:{' '}
          {(o.settings.listDiscountBp / 100).toString().replace('.', ',')} % por debajo. El neto
          descuenta las tarifas de Cardmarket del comparador como si cada carta fuera un pedido.
          «Vende pronto»: baja un 10 % o más en 30 días; «Puedes esperar»: sube un 10 % o más. El
          CSV lleva los datos que pide Cardmarket al publicar (no es su plantilla oficial de
          importación).
        </p>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Bulk y lotes
// ---------------------------------------------------------------------------

function LotCard({ lot, pool, reload }: { lot: Lot; pool: LotUnit[]; reload: () => void }) {
  const [items, setItems] = useState<LotUnit[]>(lot.items);
  const [price, setPrice] = useState((lot.suggestedCents / 100).toFixed(2).replace('.', ','));
  const [adding, setAdding] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ref = items.reduce((s, u) => s + (u.refCents ?? 0) * u.quantity, 0);
  const units = items.reduce((s, u) => s + u.quantity, 0);
  const candidates = pool.filter(
    (p) => (items.find((i) => i.sig === p.sig)?.quantity ?? 0) < p.quantity,
  );

  const remove = (sig: string) =>
    setItems((xs) =>
      xs.flatMap((x) =>
        x.sig !== sig ? [x] : x.quantity > 1 ? [{ ...x, quantity: x.quantity - 1 }] : [],
      ),
    );
  const add = () => {
    const p = pool.find((x) => x.sig === adding);
    if (!p) return;
    setItems((xs) =>
      xs.some((x) => x.sig === p.sig)
        ? xs.map((x) => (x.sig === p.sig ? { ...x, quantity: x.quantity + 1 } : x))
        : [...xs, { ...p, quantity: 1 }],
    );
    setAdding('');
  };
  const publish = () => {
    const cents = toCents(price);
    if (!Number.isInteger(cents) || cents < 0) {
      setError('Precio no válido.');
      return;
    }
    send('/api/sales', 'POST', {
      kind: 'lot',
      title: lot.title.replace(/ · \d+ cartas$/, ` · ${units} cartas`),
      platformId: 'local',
      askCents: cents,
      items: items.map((i) => itemOf(i, i.quantity)),
    })
      .then(reload)
      .catch((e: Error) => setError(e.message));
  };

  return (
    <article className="lot-card">
      <header>
        <h4>{lot.title.replace(/ · \d+ cartas$/, '')}</h4>
        <span className="muted">
          {units} cartas · referencia {eur(ref)}
        </span>
      </header>
      <details>
        <summary>Ver y ajustar cartas</summary>
        <ul className="lot-items">
          {items.map((i) => (
            <li key={i.sig}>
              <span>
                {i.quantity > 1 ? `${i.quantity} × ` : ''}
                {i.name} <span className="tag">{copyLabel(i)}</span>
              </span>
              <span className="num">{eur(i.refCents)}</span>
              <button type="button" className="link" onClick={() => remove(i.sig)}>
                Quitar
              </button>
            </li>
          ))}
        </ul>
        {candidates.length > 0 && (
          <div className="actions">
            <label className="field">
              Añadir carta de bulk
              <select value={adding} onChange={(e) => setAdding(e.target.value)}>
                <option value="">Elegir…</option>
                {candidates.map((c) => (
                  <option key={c.sig} value={c.sig}>
                    {c.name} · {copyLabel(c)} · {eur(c.refCents)}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="ghost" onClick={add} disabled={!adding}>
              Añadir
            </button>
          </div>
        )}
      </details>
      <div className="actions">
        <label className="field">
          Precio del lote (€)
          <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
        </label>
        <button type="button" onClick={publish} disabled={units === 0}>
          Marcar como publicado
        </button>
      </div>
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

function BulkView({
  o,
  grouping,
  setGrouping,
  reload,
}: {
  o: Overview;
  grouping: Grouping;
  setGrouping: (g: Grouping) => void;
  reload: () => void;
}) {
  return (
    <section className="panel" aria-label="Bulk">
      <p className="message">
        Cardmarket solo vende cartas sueltas: los lotes son para venta local, Wallapop o eBay.
      </p>
      <div className="form-grid">
        <label className="field">
          Agrupar lotes por
          <select value={grouping} onChange={(e) => setGrouping(e.target.value as Grouping)}>
            <option value="color">Color</option>
            <option value="type">Tipo</option>
            <option value="set">Edición</option>
            <option value="commander">Staples de Commander</option>
          </select>
        </label>
      </div>
      {o.lots.length === 0 ? (
        <EmptyState title="Sin lotes propuestos">
          {o.bulk.length
            ? 'No hay suficientes cartas en ningún grupo. Prueba otra agrupación o un tamaño de lote menor.'
            : `Aquí aparecerán tus repetidas de menos de ${eur(o.settings.strongMinCents)}. De cada carta conservo una copia, la más barata.`}
        </EmptyState>
      ) : (
        <div className="lot-list">
          {o.lots.map((l) => (
            <LotCard key={`${l.key}-${l.units}`} lot={l} pool={o.bulk} reload={reload} />
          ))}
        </div>
      )}
      {o.unlottedUnits > 0 && (
        <p className="hint">
          {o.unlottedUnits} unidades de bulk no entran en ningún lote con esta agrupación.
        </p>
      )}
      <p className="hint">
        Lotes de {o.settings.lotSize} cartas, ordenadas de más a menos valor, con precio sugerido
        del {o.settings.lotPctBp / 100} % de su valor de referencia. «Staples de Commander»: rango
        EDHREC hasta 3000. Puedes quitar o añadir cartas antes de publicarlo.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Publicadas y vendidas
// ---------------------------------------------------------------------------

function ListingRow({ l, reload }: { l: Listing; reload: () => void }) {
  const [price, setPrice] = useState(
    l.askCents === null ? '' : (l.askCents / 100).toFixed(2).replace('.', ','),
  );
  const [error, setError] = useState<string | null>(null);

  const sold = () => {
    const cents = toCents(price);
    if (!Number.isInteger(cents) || cents < 0) {
      setError('Indica el precio real de venta.');
      return;
    }
    // Nada se resta de la colección sin confirmación.
    if (
      !window.confirm(
        `¿Registrar la venta de «${l.title}» por ${formatMoney(cents)}? Se restarán ${l.units} cartas de la colección.`,
      )
    )
      return;
    send(`/api/sales/${l.id}/sold`, 'POST', { soldCents: cents, confirm: true })
      .then(reload)
      .catch((e: Error) => setError(e.message));
  };
  const cancel = () =>
    send(`/api/sales/${l.id}/cancel`, 'POST', {})
      .then(reload)
      .catch((e: Error) => setError(e.message));

  return (
    <li className="listing">
      <div>
        <strong>{l.title}</strong>
        <span className="tag">
          {l.units} cartas · referencia {eur(l.refCents)}
          {l.status === 'listed' ? ` · pedido ${eur(l.askCents)}` : ''}
        </span>
        {l.status === 'sold' && (
          <span className="tag">
            Vendida el {new Date(l.soldAt ?? '').toLocaleDateString('es-ES')} por {eur(l.soldCents)}{' '}
            · neto {eur(l.netCents)}
          </span>
        )}
      </div>
      {l.status === 'listed' && (
        <div className="actions">
          <label className="field">
            Precio real (€)
            <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          </label>
          <button type="button" onClick={sold}>
            Vendida
          </button>
          <button type="button" className="ghost" onClick={cancel}>
            Retirar
          </button>
        </div>
      )}
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function SalesView({ listings, reload }: { listings: Listing[]; reload: () => void }) {
  const active = listings.filter((l) => l.status === 'listed');
  const sold = listings.filter((l) => l.status === 'sold');
  const net = sold.reduce((s, l) => s + (l.netCents ?? 0), 0);
  return (
    <section className="panel" aria-label="Publicadas y vendidas">
      <h3>Publicadas ({active.length})</h3>
      {active.length === 0 ? (
        <p className="muted">Nada publicado ahora mismo.</p>
      ) : (
        <ul className="listings">
          {active.map((l) => (
            <ListingRow key={l.id} l={l} reload={reload} />
          ))}
        </ul>
      )}
      <h3>Historial de ventas</h3>
      {sold.length === 0 ? (
        <p className="muted">Aún no has registrado ventas.</p>
      ) : (
        <>
          <p>
            {sold.length} ventas · neto total <strong>{formatMoney(net)}</strong>
          </p>
          <ul className="listings">
            {sold.map((l) => (
              <ListingRow key={l.id} l={l} reload={reload} />
            ))}
          </ul>
        </>
      )}
      <p className="hint">
        Al marcar «Vendida» las cartas se restan de la colección de la app. Si importas ManaBox en
        modo reemplazo, quítalas también en ManaBox o volverán a aparecer.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------

function SellSettings({ o, reload }: { o: Overview; reload: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const save = (patch: Record<string, number>) =>
    send('/api/settings', 'PATCH', patch)
      .then(reload)
      .catch((e: Error) => setError(e.message));
  const s = o.settings;
  return (
    <details className="panel sell-settings">
      <summary>Ajustes de venta</summary>
      <div className="form-grid">
        <label className="field">
          Venta fuerte desde (€)
          <input
            inputMode="decimal"
            defaultValue={(s.strongMinCents / 100).toFixed(2).replace('.', ',')}
            onBlur={(e) => {
              const c = toCents(e.target.value);
              if (c !== s.strongMinCents) save({ sellStrongMinCents: c });
            }}
          />
        </label>
        <label className="field">
          Precio sugerido por debajo (%)
          <input
            inputMode="decimal"
            defaultValue={String(s.listDiscountBp / 100).replace('.', ',')}
            onBlur={(e) => {
              const bp = toCents(e.target.value);
              if (bp !== s.listDiscountBp) save({ sellListDiscountBp: bp });
            }}
          />
        </label>
        <label className="field">
          Tamaño de lote (cartas)
          <input
            type="number"
            min={5}
            defaultValue={s.lotSize}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (n !== s.lotSize) save({ sellBulkLotSize: n });
            }}
          />
        </label>
        <label className="field">
          Precio de lote (% del valor)
          <input
            inputMode="decimal"
            defaultValue={String(s.lotPctBp / 100)}
            onBlur={(e) => {
              const bp = toCents(e.target.value);
              if (bp !== s.lotPctBp) save({ sellBulkLotPctBp: bp });
            }}
          />
        </label>
      </div>
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}

export function Sellable() {
  const [tab, setTab] = useState<'strong' | 'bulk' | 'sales'>('strong');
  const [grouping, setGrouping] = useState<Grouping>('color');
  const [o, setO] = useState<Overview | null>(null);
  const [listings, setListings] = useState<Listing[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    json<Overview>(`/api/sellable?grouping=${grouping}`)
      .then(setO)
      .catch((e: Error) => setError(e.message));
    json<{ listings: Listing[] }>('/api/sales')
      .then((r) => setListings(r.listings))
      .catch(() => setListings([]));
  }, [grouping]);

  useEffect(reload, [reload]);

  if (error)
    return (
      <p className="message error" role="alert">
        {error}
      </p>
    );
  if (!o) return <Skeleton lines={6} />;
  const listed = listings.filter((l) => l.status === 'listed').length;

  return (
    <div className="sellable-view">
      <div className="metrics">
        <MetricCard
          label="Ventas fuertes"
          value={eur(o.strongTotals.refCents)}
          hint={`${o.strongTotals.units} unidades · neto estimado ${eur(o.strongTotals.netCents)}`}
        />
        <MetricCard
          label="Bulk"
          value={eur(o.bulkTotals.refCents)}
          hint={`${o.bulkTotals.units} unidades · en lotes ${eur(o.bulkTotals.suggestedCents)}`}
        />
        <MetricCard
          label="Pendientes de elegir"
          value={String(o.pending.length)}
          hint={o.noSell.length ? `${o.noSell.length} marcadas «No vender»` : undefined}
        />
      </div>
      <div className="view-switch">
        <button type="button" aria-pressed={tab === 'strong'} onClick={() => setTab('strong')}>
          Ventas fuertes{o.pending.length ? ` · ${o.pending.length} por elegir` : ''}
        </button>
        <button type="button" aria-pressed={tab === 'bulk'} onClick={() => setTab('bulk')}>
          Bulk
        </button>
        <button type="button" aria-pressed={tab === 'sales'} onClick={() => setTab('sales')}>
          Publicadas y vendidas{listed ? ` (${listed})` : ''}
        </button>
      </div>
      {tab === 'strong' && <StrongView o={o} reload={reload} />}
      {tab === 'bulk' && (
        <BulkView o={o} grouping={grouping} setGrouping={setGrouping} reload={reload} />
      )}
      {tab === 'sales' && <SalesView listings={listings} reload={reload} />}
      <SellSettings o={o} reload={reload} />
      <p className="hint">
        Una carta es vendible si tienes más de una unidad, sumando todas sus ediciones, acabados e
        idiomas. Precios del {o.priceDate ? new Date(o.priceDate).toLocaleDateString('es-ES') : '—'}
        : actualiza los precios antes si quieres datos de hoy. No es asesoramiento financiero.
      </p>
    </div>
  );
}
