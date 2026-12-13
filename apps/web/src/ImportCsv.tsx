import { useState } from 'react';
import { ManaboxFolder } from './ManaboxFolder';
import { EmptyState, MetricCard } from './ui';

// Realidad › Importar CSV (R2, APP-07). De momento, ManaBox.

interface PreviewRow {
  line: number;
  name: string;
  quantity: number;
  finish: string;
  condition: string;
  language: string;
  problem: string | null;
}

interface Preview {
  matched: number;
  unmatched: number;
  cards: number;
  rows: PreviewRow[];
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  return data;
}

export function ImportCsv() {
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onFile = async (f: File | undefined) => {
    setPreview(null);
    setMessage(null);
    setError(null);
    if (!f) return;
    const csv = await f.text();
    setFile({ name: f.name, csv });
    try {
      setPreview(await post<Preview>('/api/import/manabox/preview', { csv }));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const commit = async (mode: 'add' | 'replace') => {
    if (!file) return;
    if (
      mode === 'replace' &&
      !window.confirm(
        'Se borrarán las cartas importadas antes desde ManaBox y se cargará este archivo. Las añadidas a mano se mantienen. ¿Continuar?',
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const r = await post<{ imported: number; skipped: number }>('/api/import/manabox/commit', {
        csv: file.csv,
        filename: file.name,
        mode,
      });
      setMessage(
        `Importadas ${r.imported} filas${r.skipped ? `; ${r.skipped} se han saltado por los problemas indicados` : ''}. Ya las tienes en Colección.`,
      );
      setPreview(null);
      setFile(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const problems = preview?.rows.filter((r) => r.problem) ?? [];

  return (
    <div className="import">
      <ManaboxFolder />
      <section className="panel" aria-label="Archivo">
        <p className="muted">
          O sube el archivo a mano. En ManaBox: Colección › menú › Exportar › CSV. Primero verás una
          vista previa; nada se importa hasta que lo confirmes.
        </p>
        <label className="field">
          Archivo CSV de ManaBox
          <input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
        {message && (
          <p className="message" role="status">
            {message}
          </p>
        )}
      </section>

      {preview && (
        <section className="panel" aria-label="Vista previa">
          <div className="metrics">
            <MetricCard label="Filas correctas" value={String(preview.matched)} />
            <MetricCard label="Cartas" value={String(preview.cards)} />
            <MetricCard
              label="Filas con problema"
              value={String(preview.unmatched)}
              hint="no se importarán"
            />
          </div>
          <div className="actions">
            <button
              type="button"
              disabled={busy || preview.matched === 0}
              onClick={() => commit('add')}
            >
              Añadir a la colección
            </button>
            <button
              type="button"
              className="ghost"
              disabled={busy || preview.matched === 0}
              onClick={() => commit('replace')}
            >
              Reemplazar lo importado de ManaBox
            </button>
          </div>
          {problems.length > 0 ? (
            <table>
              <caption className="muted">Filas con problema</caption>
              <thead>
                <tr>
                  <th scope="col">Línea</th>
                  <th scope="col">Carta</th>
                  <th scope="col">Problema</th>
                </tr>
              </thead>
              <tbody>
                {problems.map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td>{r.name}</td>
                    <td>{r.problem}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <EmptyState title="Todas las filas se han reconocido" />
          )}
        </section>
      )}
    </div>
  );
}
