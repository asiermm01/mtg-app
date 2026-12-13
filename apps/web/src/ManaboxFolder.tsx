import { useCallback, useEffect, useState } from 'react';

// APP-20: actualizar la colección desde ManaBox con un clic. Lee el CSV más reciente de la carpeta
// sincronizada, enseña las diferencias y reemplaza lo importado de ManaBox al confirmar.

interface DiffEntry {
  cardId: string;
  name: string;
  setCode: string;
  finish: string;
  language: string;
  condition: string;
  before: number;
  after: number;
}
interface Status {
  folder: string | null;
  exists: boolean;
  latest: { name: string; modifiedAt: string; size: number } | null;
  lastImportAt: string | null;
  alreadyImported: boolean;
  olderThanLastImport: boolean;
  diff: {
    added: DiffEntry[];
    changed: DiffEntry[];
    removed: DiffEntry[];
    unitsBefore: number;
    unitsAfter: number;
    skipped: Array<{ line: number; name: string; problem: string }>;
    manualUnits: number;
  } | null;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
const label = (e: DiffEntry) =>
  `${e.name} · ${e.setCode.toUpperCase()} · ${e.finish === 'nonfoil' ? 'normal' : e.finish} · ${e.language.toUpperCase()} · ${e.condition}`;

function DiffList({
  title,
  items,
  show,
}: {
  title: string;
  items: DiffEntry[];
  show: (e: DiffEntry) => string;
}) {
  if (items.length === 0) return null;
  return (
    <details>
      <summary>
        {title}: {items.length}
      </summary>
      <ul className="diff-list">
        {items.slice(0, 200).map((e) => (
          <li key={`${e.cardId}${e.finish}${e.language}${e.condition}`}>
            {label(e)} <span className="muted">{show(e)}</span>
          </li>
        ))}
        {items.length > 200 && <li className="muted">… y {items.length - 200} más</li>}
      </ul>
    </details>
  );
}

export function ManaboxFolder({ onImported }: { onImported?: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const check = useCallback(() => {
    setError(null);
    setBusy(true);
    fetch('/api/import/manabox/folder')
      .then(async (r) => {
        const body = (await r.json()) as Status & { error?: string };
        if (!r.ok) throw new Error(body.error ?? 'No se pudo leer la carpeta.');
        setStatus(body);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  }, []);

  useEffect(check, [check]);

  const apply = async () => {
    if (!status?.latest || !status.diff) return;
    const d = status.diff;
    // Nada se reemplaza sin confirmación.
    if (
      !window.confirm(
        `¿Actualizar desde ${status.latest.name}? Lo importado de ManaBox pasa de ${d.unitsBefore} a ${d.unitsAfter} cartas (${d.added.length} altas, ${d.changed.length} cambios, ${d.removed.length} bajas). Lo añadido a mano no cambia.`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch('/api/import/manabox/folder/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fileName: status.latest.name, confirm: true }),
      });
      const body = (await r.json()) as { imported?: number; cards?: number; error?: string };
      if (!r.ok) throw new Error(body.error ?? 'No se pudo importar.');
      setMessage(`Colección actualizada: ${body.cards ?? 0} cartas importadas de ManaBox.`);
      onImported?.();
      check();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const d = status?.diff;
  const changes = d ? d.added.length + d.changed.length + d.removed.length : 0;

  return (
    <section className="panel manabox-folder" aria-label="Actualizar desde ManaBox">
      <h3>Actualizar desde ManaBox con un clic</h3>
      {!status ? (
        <p className="muted">{busy ? 'Buscando el CSV…' : ''}</p>
      ) : !status.folder ? (
        <p className="muted">
          Configura la carpeta sincronizada donde exportas el CSV de ManaBox (Google Drive, iCloud u
          OneDrive) en <a href="#/realidad/datos">Datos y ajustes</a>, o pon MANABOX_DIR en el
          archivo .env.
        </p>
      ) : !status.exists ? (
        <p className="message error">
          La carpeta {status.folder} no existe en este ordenador. Revísala en Datos y ajustes.
        </p>
      ) : !status.latest ? (
        <p className="muted">
          No hay ningún CSV en {status.folder}. En ManaBox: Colección › menú › Exportar › CSV y
          guárdalo en esa carpeta.
        </p>
      ) : (
        <>
          <p>
            CSV más reciente: <strong>{status.latest.name}</strong> ·{' '}
            {when(status.latest.modifiedAt)}
            {status.lastImportAt ? ` · última importación: ${when(status.lastImportAt)}` : ''}
          </p>
          {status.alreadyImported && (
            <p className="muted">
              Ya importaste este archivo. Exporta de nuevo desde ManaBox para actualizar.
            </p>
          )}
          {status.olderThanLastImport && (
            <p className="message error">
              Este CSV es anterior a tu última importación: ¿has exportado de nuevo desde el móvil y
              se ha sincronizado la carpeta?
            </p>
          )}
          {d && (
            <>
              <p>
                {changes === 0
                  ? 'Sin cambios respecto a lo importado de ManaBox.'
                  : `${d.added.length} altas, ${d.changed.length} cambios de cantidad y ${d.removed.length} bajas. Lo importado de ManaBox pasa de ${d.unitsBefore} a ${d.unitsAfter} cartas; las ${d.manualUnits} añadidas a mano no cambian.`}
              </p>
              <DiffList title="Altas" items={d.added} show={(e) => `+${e.after}`} />
              <DiffList
                title="Cambios"
                items={d.changed}
                show={(e) => `${e.before} → ${e.after}`}
              />
              <DiffList title="Bajas" items={d.removed} show={(e) => `−${e.before}`} />
              {d.skipped.length > 0 && (
                <details>
                  <summary>Filas que no se importan: {d.skipped.length}</summary>
                  <ul className="diff-list">
                    {d.skipped.slice(0, 100).map((s) => (
                      <li key={s.line}>
                        Línea {s.line}: {s.name} <span className="muted">{s.problem}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </>
      )}
      <div className="actions">
        <button type="button" onClick={apply} disabled={busy || !d || changes === 0}>
          Actualizar desde ManaBox
        </button>
        <button type="button" className="ghost" onClick={check} disabled={busy}>
          Volver a buscar
        </button>
      </div>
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
  );
}
