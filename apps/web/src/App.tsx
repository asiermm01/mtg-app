import type { HealthResponse } from '@mtg/shared';
import { useCallback, useEffect, useState } from 'react';
import { fetchHealth } from './api';
import { CardSearch } from './CardSearch';
import { DataPanel } from './DataPanel';

// Pantalla provisional: actualización de datos y buscador de cartas con precios.
// El diseño de Realidad y Ficción llega en APP-05.
export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    fetchHealth()
      .then(setHealth)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  const onUpdated = useCallback(() => setRefreshKey((k) => k + 1), []);

  return (
    <main className="shell">
      <header>
        <h1>MTG · Realidad y Ficción</h1>
        <p className="muted">Versión provisional. El diseño definitivo llega en APP-05.</p>
      </header>

      {error && (
        <p className="message error">
          El servidor no responde ({error}). Comprueba que <code>npm run dev</code> sigue en marcha.
        </p>
      )}

      {health && (
        <>
          <DataPanel onUpdated={onUpdated} />
          <CardSearch refreshKey={refreshKey} />
        </>
      )}

      <footer aria-live="polite">
        {health && (
          <p className="status">
            Servidor v{health.version} · base de datos{' '}
            {health.database.ok
              ? `lista (${health.database.migrations} migraciones)`
              : 'con errores'}{' '}
            · IA {health.aiConfigured ? 'configurada' : 'sin configurar'}
          </p>
        )}
        {!health && !error && <p className="status">Conectando con el servidor…</p>}
      </footer>
    </main>
  );
}
