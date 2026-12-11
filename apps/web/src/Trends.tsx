import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { EmptyState, Skeleton } from './ui';

// Realidad › Tendencias de uso (R7, APP-12).

interface RankMover {
  oracleId: string;
  name: string;
  fromRank: number;
  toRank: number;
  gained: number;
}

interface Rising {
  latestDate: string | null;
  baseDate: string | null;
  cards: RankMover[];
}

interface ArchetypeTrend {
  archetype: string;
  format: string;
  source: string;
  date: string;
  share: number;
  previousDate: string | null;
  change: number | null;
}

function day(iso: string | null): string {
  return iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('es-ES') : '—';
}

function share(v: number): string {
  return `${(v * 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} %`;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

function ImportUsage({ onImported }: { onImported: () => void }) {
  const [kind, setKind] = useState<'archetypes' | 'cards'>('archetypes');
  const [format, setFormat] = useState('modern');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [source, setSource] = useState('');
  const [text, setText] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await json<{ imported: number; errors: string[] }>('/api/usage/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, text, format, date, source }),
      });
      setMessage(
        `Importadas ${r.imported} filas.${r.errors.length ? ` Con problemas: ${r.errors.join(' ')}` : ''}`,
      );
      if (r.imported) {
        setText('');
        onImported();
      }
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  return (
    <details className="panel import-deck">
      <summary>Añadir datos a mano</summary>
      <p className="muted">
        Copia los datos de una web de metajuego y pégalos aquí: una fila por línea, separada por
        comas, punto y coma o tabuladores. Así se guarda el histórico sin extraer nada de forma
        automática.
      </p>
      <form className="form-grid" onSubmit={submit}>
        <label className="field">
          Tipo de datos
          <select value={kind} onChange={(e) => setKind(e.target.value as 'archetypes' | 'cards')}>
            <option value="archetypes">Cuota de arquetipos («arquetipo, cuota»)</option>
            <option value="cards">Uso de cartas («carta, nº de mazos»)</option>
          </select>
        </label>
        <label className="field">
          Formato
          <input value={format} onChange={(e) => setFormat(e.target.value)} />
        </label>
        <label className="field">
          Fecha de los datos
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="field">
          Fuente (opcional)
          <input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="p. ej. MTGTop8"
          />
        </label>
        <label className="field wide">
          Datos
          <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="field">
          <button type="submit" disabled={!text.trim()}>
            Guardar
          </button>
        </div>
      </form>
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
    </details>
  );
}

export function Trends() {
  const [days, setDays] = useState(30);
  const [rising, setRising] = useState<Rising | null>(null);
  const [archetypes, setArchetypes] = useState<ArchetypeTrend[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([
      json<Rising>(`/api/usage/rising?days=${days}`),
      json<{ archetypes: ArchetypeTrend[] }>('/api/usage/archetypes'),
    ])
      .then(([r, a]) => {
        setRising(r);
        setArchetypes(a.archetypes);
      })
      .catch((e: Error) => setError(e.message));
  }, [days]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="trends">
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      <section className="panel" aria-label="Cartas que suben en Commander">
        <h2>Cartas que suben en Commander</h2>
        <p className="muted">
          Según el rango de popularidad de EDHREC que incluyen los datos de Scryfall. Se guarda una
          foto cada vez que actualizas el catálogo.
        </p>
        <fieldset className="field segmented">
          <legend>Comparar con hace</legend>
          {[7, 30, 180].map((d) => (
            <label key={d} className="chip">
              <input
                type="radio"
                name="usage-days"
                checked={days === d}
                onChange={() => setDays(d)}
              />
              {d} días
            </label>
          ))}
        </fieldset>
        {!rising && !error && <Skeleton lines={4} />}
        {rising && !rising.baseDate && (
          <EmptyState title="Aún no hay dos fotos que comparar">
            {rising.latestDate
              ? `La primera es del ${day(rising.latestDate)}. Vuelve a actualizar el catálogo dentro de ${days} días.`
              : 'Actualiza el catálogo en Datos para guardar la primera.'}
          </EmptyState>
        )}
        {rising?.baseDate && (
          <div className="table-scroll">
            <table className="changes">
              <caption className="muted">
                Del {day(rising.baseDate)} al {day(rising.latestDate)} · rango más bajo = más
                popular
              </caption>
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
                    Puestos ganados
                  </th>
                </tr>
              </thead>
              <tbody>
                {rising.cards.map((c) => (
                  <tr key={c.oracleId}>
                    <td>{c.name}</td>
                    <td className="num">{c.fromRank.toLocaleString('es-ES')}</td>
                    <td className="num">{c.toRank.toLocaleString('es-ES')}</td>
                    <td className="num up">+{c.gained.toLocaleString('es-ES')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-label="Arquetipos">
        <h2>Arquetipos</h2>
        {archetypes && archetypes.length === 0 && (
          <EmptyState title="Sin datos de arquetipos">
            Añádelos a mano con el formulario de abajo.
          </EmptyState>
        )}
        {archetypes && archetypes.length > 0 && (
          <div className="table-scroll">
            <table className="changes">
              <thead>
                <tr>
                  <th scope="col">Arquetipo</th>
                  <th scope="col">Formato</th>
                  <th scope="col">Fuente y fecha</th>
                  <th scope="col" className="num">
                    Cuota
                  </th>
                  <th scope="col" className="num">
                    Cambio
                  </th>
                </tr>
              </thead>
              <tbody>
                {archetypes.map((a) => (
                  <tr key={`${a.format}-${a.source}-${a.archetype}`}>
                    <td>{a.archetype}</td>
                    <td>{a.format}</td>
                    <td>
                      {a.source} · {day(a.date)}
                    </td>
                    <td className="num">{share(a.share)}</td>
                    <td className={`num ${(a.change ?? 0) < 0 ? 'down' : 'up'}`}>
                      {a.change === null
                        ? '—'
                        : `${a.change >= 0 ? '+' : '−'}${(Math.abs(a.change) * 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} pts`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ImportUsage onImported={load} />
    </div>
  );
}
