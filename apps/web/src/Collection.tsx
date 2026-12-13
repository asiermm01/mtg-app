import { formatMoney } from '@mtg/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  api,
  type CardRecord,
  type CollectionItem,
  type CollectionResponse,
  collectionApi,
  type NameMatch,
} from './api';
import { EmptyState, MetricCard, Skeleton } from './ui';

// Realidad › Colección (R1, APP-06).

const ROW_HEIGHT = 44;
const VIEWPORT_ROWS = 14;
const FINISH_LABEL: Record<string, string> = { nonfoil: 'Normal', foil: 'Foil', etched: 'Etched' };
const CONDITIONS = ['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'];
const COLORS: Array<[string, string]> = [
  ['W', 'Blanco'],
  ['U', 'Azul'],
  ['B', 'Negro'],
  ['R', 'Rojo'],
  ['G', 'Verde'],
  ['C', 'Incoloro'],
];

function money(cents: number | null): string {
  return cents === null ? '—' : formatMoney(cents);
}

function signed(cents: number | null): string | undefined {
  if (cents === null) return undefined;
  return `${cents >= 0 ? '+' : '−'}${formatMoney(Math.abs(cents))}`;
}

function eurosToCents(value: string): number | null {
  const n = Number(value.replace(',', '.'));
  return value.trim() === '' || !Number.isFinite(n) ? null : Math.round(n * 100);
}

/**
 * Tabla virtualizada: solo se pintan las filas visibles, así 5.000 cartas van fluidas.
 * Usa roles ARIA de tabla sobre div porque una <table> no admite filas posicionadas
 * (por eso biome.json desactiva useSemanticElements en este archivo).
 */
function VirtualTable({
  items,
  onEdit,
  onOpen,
  onDelete,
}: {
  items: CollectionItem[];
  onEdit: (item: CollectionItem, quantity: number) => void;
  onOpen: (item: CollectionItem) => void;
  onDelete: (item: CollectionItem) => void;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 4);
  const visible = items.slice(first, first + VIEWPORT_ROWS + 8);
  return (
    <div
      className="vtable"
      role="table"
      aria-label="Cartas de la colección"
      aria-rowcount={items.length + 1}
    >
      <div className="vrow vhead" role="row">
        <span role="columnheader">Carta</span>
        <span role="columnheader">Edición</span>
        <span role="columnheader">Acabado</span>
        <span role="columnheader">Cant.</span>
        <span role="columnheader">Cardmarket</span>
        <span role="columnheader">Media</span>
        <span role="columnheader">Plusvalía</span>
        <span role="columnheader">
          <span className="visually-hidden">Acciones</span>
        </span>
      </div>
      <div
        className="vbody"
        style={{ height: Math.min(items.length, VIEWPORT_ROWS) * ROW_HEIGHT }}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div style={{ height: items.length * ROW_HEIGHT, position: 'relative' }}>
          {visible.map((item, i) => (
            <div
              key={item.id}
              className="vrow"
              role="row"
              aria-rowindex={first + i + 2}
              style={{
                position: 'absolute',
                top: (first + i) * ROW_HEIGHT,
                height: ROW_HEIGHT,
                left: 0,
                right: 0,
              }}
            >
              <span role="cell" className="cell-name">
                {item.name}
              </span>
              <span role="cell">
                {item.setCode.toUpperCase()} {item.collectorNumber}
              </span>
              <span role="cell">
                {FINISH_LABEL[item.finish]} · {item.condition}
              </span>
              <span role="cell">
                <input
                  type="number"
                  min={1}
                  className="qty"
                  aria-label={`Cantidad de ${item.name}`}
                  defaultValue={item.quantity}
                  onBlur={(e) => {
                    const q = Number(e.target.value);
                    if (Number.isInteger(q) && q >= 1 && q !== item.quantity) onEdit(item, q);
                  }}
                />
              </span>
              <span role="cell" className="num">
                {money(item.cardmarketCents)}
              </span>
              <span role="cell" className="num">
                {money(item.platformAvgCents)}
              </span>
              <span
                role="cell"
                className={`num ${(item.gainCardmarketCents ?? 0) < 0 ? 'down' : 'up'}`}
              >
                {signed(item.gainCardmarketCents) ?? '—'}
              </span>
              <span role="cell" className="row-actions">
                <button type="button" className="ghost" onClick={() => onOpen(item)}>
                  Editar<span className="visually-hidden"> {item.name}</span>
                </button>
                <button type="button" className="ghost" onClick={() => onDelete(item)}>
                  Borrar<span className="visually-hidden"> {item.name}</span>
                </button>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Edición completa de una entrada en un diálogo nativo (Esc lo cierra y el foco vuelve solo). */
function EditItem({
  item,
  onClose,
  onSaved,
}: {
  item: CollectionItem;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [quantity, setQuantity] = useState(item.quantity);
  const [finish, setFinish] = useState<string>(item.finish);
  const [condition, setCondition] = useState(item.condition);
  const [language, setLanguage] = useState(item.language);
  const [price, setPrice] = useState(
    item.purchasePriceCents === null ? '' : String(item.purchasePriceCents / 100).replace('.', ','),
  );
  const [error, setError] = useState<string | null>(null);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await collectionApi.update(item.id, {
        quantity,
        finish: finish as CollectionItem['finish'],
        condition,
        language,
        purchasePriceCents: eurosToCents(price),
      });
      onSaved();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <dialog
      open
      className="edit-dialog"
      aria-labelledby="edit-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <form onSubmit={save}>
        <h2 id="edit-title">
          {item.name} · {item.setCode.toUpperCase()} {item.collectorNumber}
        </h2>
        <div className="form-grid">
          <label className="field">
            Cantidad
            <input
              type="number"
              min={1}
              value={quantity}
              onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
            />
          </label>
          <label className="field">
            Acabado
            <select value={finish} onChange={(e) => setFinish(e.target.value)}>
              {Object.entries(FINISH_LABEL).map(([f, l]) => (
                <option key={f} value={f}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Estado
            <select value={condition} onChange={(e) => setCondition(e.target.value)}>
              {CONDITIONS.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Idioma
            <input value={language} onChange={(e) => setLanguage(e.target.value.toLowerCase())} />
          </label>
          <label className="field">
            Precio de compra por unidad (€)
            <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          </label>
        </div>
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="submit">Guardar</button>
          <button type="button" className="ghost" onClick={onClose}>
            Cancelar
          </button>
        </div>
      </form>
    </dialog>
  );
}

function AddCard({ onAdded }: { onAdded: () => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<NameMatch[]>([]);
  const [printings, setPrintings] = useState<CardRecord[]>([]);
  const [cardId, setCardId] = useState('');
  const [finish, setFinish] = useState('nonfoil');
  const [condition, setCondition] = useState('NM');
  const [language, setLanguage] = useState('es');
  const [quantity, setQuantity] = useState(1);
  const [price, setPrice] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [picked, setPicked] = useState('');

  useEffect(() => {
    if (query.trim().length < 2 || query === picked) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .search(query)
        .then((r) => setResults(r.results))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query, picked]);

  const pick = async (m: NameMatch) => {
    setPicked(m.name);
    setQuery(m.name);
    setResults([]);
    const r = await api.printings(m.oracleId);
    setPrintings(r.printings);
    setCardId(r.printings[0]?.id ?? '');
  };

  const printing = printings.find((p) => p.id === cardId);
  const finishes = printing?.finishes?.length ? printing.finishes : ['nonfoil', 'foil'];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!cardId) return;
    try {
      await collectionApi.add({
        cardId,
        quantity,
        finish: (finishes.includes(finish) ? finish : finishes[0]) as CollectionItem['finish'],
        condition,
        language,
        purchasePriceCents: eurosToCents(price),
      });
      setMessage(`Añadida: ${quantity} × ${printing?.name ?? 'carta'}.`);
      setQuantity(1);
      setPrice('');
      onAdded();
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  return (
    <form className="add-card" onSubmit={submit}>
      <h2>Añadir carta</h2>
      <div className="form-grid">
        <label className="field wide">
          Nombre
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Escribe al menos 2 letras"
          />
        </label>
        {results.length > 0 && (
          <ul className="results wide">
            {results.map((r) => (
              <li key={r.oracleId}>
                <button type="button" className="result" onClick={() => pick(r)}>
                  {r.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {printings.length > 0 && (
          <>
            <label className="field wide">
              Edición
              <select value={cardId} onChange={(e) => setCardId(e.target.value)}>
                {printings.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.setName} ({p.setCode.toUpperCase()}) · nº {p.collectorNumber}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Acabado
              <select value={finish} onChange={(e) => setFinish(e.target.value)}>
                {finishes.map((f) => (
                  <option key={f} value={f}>
                    {FINISH_LABEL[f] ?? f}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Estado
              <select value={condition} onChange={(e) => setCondition(e.target.value)}>
                {CONDITIONS.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="field">
              Idioma
              <select value={language} onChange={(e) => setLanguage(e.target.value)}>
                {['es', 'en', 'fr', 'de', 'it', 'pt', 'ja'].map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            </label>
            <label className="field">
              Cantidad
              <input
                type="number"
                min={1}
                value={quantity}
                onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
              />
            </label>
            <label className="field">
              Precio de compra por unidad (€, opcional)
              <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            </label>
            <div className="field">
              <button type="submit">Añadir a la colección</button>
            </div>
          </>
        )}
      </div>
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
    </form>
  );
}

export function Collection() {
  const [data, setData] = useState<CollectionResponse | null>(null);
  const [gridLimit, setGridLimit] = useState(60);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'tabla' | 'cuadricula'>('tabla');
  const [editing, setEditing] = useState<CollectionItem | null>(null);
  const [filters, setFilters] = useState({
    q: '',
    colors: '',
    rarity: '',
    format: '',
    set: '',
    minCents: '',
    sort: 'name',
  });

  const load = useCallback(() => {
    collectionApi
      .list(filters)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, [filters]);

  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);

  const set = (key: keyof typeof filters, value: string) =>
    setFilters((f) => ({ ...f, [key]: value }));
  const toggleColor = (c: string) =>
    set('colors', filters.colors.includes(c) ? filters.colors.replace(c, '') : filters.colors + c);

  const onEdit = (item: CollectionItem, quantity: number) =>
    collectionApi
      .update(item.id, { quantity })
      .then(load)
      .catch((e: Error) => setError(e.message));

  const onDelete = (item: CollectionItem) => {
    // Nada se borra sin confirmación.
    if (
      !window.confirm(
        `¿Borrar ${item.quantity} × ${item.name} (${item.setCode.toUpperCase()}) de la colección?`,
      )
    ) {
      return;
    }
    collectionApi
      .remove(item.id)
      .then(load)
      .catch((e: Error) => setError(e.message));
  };

  const all = data?.all;
  const t = data?.totals;

  return (
    <div className="collection">
      {all && (
        <div className="metrics">
          <MetricCard
            label="Cartas"
            value={all.cards.toLocaleString('es-ES')}
            hint={`${all.entries} entradas`}
          />
          <MetricCard label="Valor (Cardmarket)" value={money(all.valueCardmarketCents)} />
          <MetricCard
            label="Valor (media de plataformas)"
            value={money(all.valueAverageCents)}
            hint="orientativo"
          />
          <MetricCard
            label="Plusvalía (Cardmarket)"
            value={all.gainCardmarketCents === null ? '—' : money(all.gainCardmarketCents)}
            change={signed(all.gainCardmarketCents)}
            hint={
              all.costCents
                ? `sobre ${money(all.costCents)} de compra`
                : 'añade precios de compra para verla'
            }
          />
        </div>
      )}
      {all && all.unpricedCards > 0 && (
        <p className="muted">
          {all.unpricedCards} cartas sin precio no suman al valor (valen menos de 1 € o faltan
          datos).
        </p>
      )}

      <AddCard onAdded={load} />

      <section className="panel" aria-label="Filtros y lista">
        <div className="filters">
          <label className="field">
            Buscar
            <input type="search" value={filters.q} onChange={(e) => set('q', e.target.value)} />
          </label>
          <fieldset className="field colors">
            <legend>Color</legend>
            {COLORS.map(([c, label]) => (
              <label key={c} className="chip">
                <input
                  type="checkbox"
                  checked={filters.colors.includes(c)}
                  onChange={() => toggleColor(c)}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <label className="field">
            Rareza
            <select value={filters.rarity} onChange={(e) => set('rarity', e.target.value)}>
              <option value="">Todas</option>
              <option value="common">Común</option>
              <option value="uncommon">Infrecuente</option>
              <option value="rare">Rara</option>
              <option value="mythic">Mítica</option>
            </select>
          </label>
          <label className="field">
            Formato
            <select value={filters.format} onChange={(e) => set('format', e.target.value)}>
              <option value="">Todos</option>
              {['commander', 'modern', 'pioneer', 'standard', 'legacy', 'vintage', 'pauper'].map(
                (f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ),
              )}
            </select>
          </label>
          <label className="field">
            Set
            <input
              value={filters.set}
              onChange={(e) => set('set', e.target.value)}
              placeholder="p. ej. mom"
            />
          </label>
          <label className="field">
            Precio mínimo (€)
            <input
              inputMode="decimal"
              value={filters.minCents === '' ? '' : String(Number(filters.minCents) / 100)}
              onChange={(e) => set('minCents', String(eurosToCents(e.target.value) ?? ''))}
            />
          </label>
          <label className="field">
            Orden
            <select value={filters.sort} onChange={(e) => set('sort', e.target.value)}>
              <option value="name">Nombre</option>
              <option value="value">Valor</option>
              <option value="gain">Plusvalía</option>
              <option value="set">Edición</option>
              <option value="added">Añadidas recientemente</option>
            </select>
          </label>
        </div>
        <div className="view-switch" role="group" aria-label="Vista">
          <button type="button" aria-pressed={view === 'tabla'} onClick={() => setView('tabla')}>
            Tabla
          </button>
          <button
            type="button"
            aria-pressed={view === 'cuadricula'}
            onClick={() => setView('cuadricula')}
          >
            Cuadrícula
          </button>
          {t && (
            <span className="muted">
              {t.cards} cartas filtradas · {money(t.valueCardmarketCents)}
            </span>
          )}
        </div>

        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
        {!data && !error && <Skeleton lines={5} />}
        {data && data.all.entries === 0 && (
          <EmptyState title="Tu colección está vacía">
            Añade cartas con el formulario o, más adelante, importa tu CSV de ManaBox.
          </EmptyState>
        )}
        {data && data.all.entries > 0 && data.items.length === 0 && (
          <EmptyState title="Ninguna carta coincide con los filtros" />
        )}
        {data && data.items.length > 0 && view === 'tabla' && (
          <VirtualTable
            items={data.items}
            onEdit={onEdit}
            onOpen={setEditing}
            onDelete={onDelete}
          />
        )}
        {data && data.items.length > 0 && view === 'cuadricula' && (
          <ul className="card-grid">
            {data.items.slice(0, gridLimit).map((item) => (
              <li key={item.id} className="grid-card">
                {item.imageSmall ? (
                  <img src={item.imageSmall} alt="" width={146} height={204} loading="lazy" />
                ) : (
                  <div className="grid-placeholder" aria-hidden="true" />
                )}
                <strong>{item.name}</strong>
                <span className="muted">
                  {item.quantity} × {item.setCode.toUpperCase()} · {FINISH_LABEL[item.finish]}
                </span>
                <span>{money(item.cardmarketCents)}</span>
              </li>
            ))}
          </ul>
        )}
        {data && view === 'cuadricula' && data.items.length > gridLimit && (
          <div className="actions">
            <button type="button" className="ghost" onClick={() => setGridLimit((n) => n + 60)}>
              Ver 60 más
            </button>
            <span className="muted">
              {gridLimit} de {data.items.length} cartas
            </span>
          </div>
        )}
      </section>
      {editing && <EditItem item={editing} onClose={() => setEditing(null)} onSaved={load} />}
    </div>
  );
}
