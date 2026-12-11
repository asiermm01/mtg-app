import { useCallback, useEffect, useState } from 'react';

// Trabajos automáticos locales y copias de seguridad (APP-18).

interface Job {
  id: string;
  label: string;
  everyHours: number;
  running: boolean;
  last: { startedAt: string; status: string; message: string | null; ms: number | null } | null;
  lastError: { startedAt: string; message: string | null } | null;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
}

export function JobsPanel() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [backups, setBackups] = useState<Array<{ file: string; bytes: number }>>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch('/api/jobs')
      .then(
        (r) =>
          r.json() as Promise<{ jobs: Job[]; backups: Array<{ file: string; bytes: number }> }>,
      )
      .then((r) => {
        setJobs(r.jobs);
        setBackups(r.backups);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const run = async (id: string) => {
    setError(null);
    const res = await fetch(`/api/jobs/${id}/run`, { method: 'POST' });
    if (!res.ok)
      setError(
        ((await res.json().catch(() => ({}))) as { error?: string }).error ??
          'No se pudo ejecutar.',
      );
    load();
  };

  return (
    <section className="panel" aria-label="Trabajos automáticos">
      <h2>Trabajos automáticos</h2>
      <p className="muted">
        Se ejecutan solos al arrancar y cada hora si toca. Solo hacen cálculos locales y copias:
        nunca descargan datos ni usan la IA.
      </p>
      {error && <p className="message error">{error}</p>}
      {jobs && (
        <div className="table-scroll">
          <table className="changes">
            <thead>
              <tr>
                <th scope="col">Trabajo</th>
                <th scope="col">Cada</th>
                <th scope="col">Última ejecución</th>
                <th scope="col">Resultado</th>
                <th scope="col">
                  <span className="visually-hidden">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td>{j.label}</td>
                  <td>{j.everyHours} h</td>
                  <td>
                    {j.last ? when(j.last.startedAt) : 'nunca'}
                    {j.last?.ms !== null && j.last?.ms !== undefined ? (
                      <span className="hint"> · {(j.last.ms / 1000).toFixed(1)} s</span>
                    ) : null}
                  </td>
                  <td className={j.last?.status === 'error' ? 'down' : undefined}>
                    {j.running ? 'en marcha…' : (j.last?.message ?? '—')}
                    {j.lastError && j.last?.status !== 'error' && (
                      <span className="hint">
                        {' '}
                        · último error el {when(j.lastError.startedAt)}: {j.lastError.message}
                      </span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="ghost small"
                      disabled={j.running}
                      onClick={() => run(j.id)}
                    >
                      Ejecutar ahora<span className="visually-hidden"> {j.label}</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h3>Copias de seguridad</h3>
      {backups.length === 0 ? (
        <p className="muted">Aún no hay copias. La primera se hace al arrancar el servidor.</p>
      ) : (
        <ul className="summary-list">
          {backups.map((b) => (
            <li key={b.file}>
              {b.file} · {(b.bytes / 1_048_576).toFixed(1)} MB
            </li>
          ))}
        </ul>
      )}
      <p className="hint">
        Se guardan en data/backups (7 diarias y 4 semanales). Para restaurar una, para el servidor y
        ejecuta <code>npm run db:restore -- nombre-del-archivo.db</code>.
      </p>
    </section>
  );
}
