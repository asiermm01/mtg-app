import type { HealthResponse } from '@mtg/shared';
import { useEffect, useState } from 'react';
import { fetchHealth } from './api';

// Pantalla provisional de APP-02. El diseño real llega en APP-05.
export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchHealth()
      .then(setHealth)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  return (
    <main className="shell">
      <h1>MTG · Realidad y Ficción</h1>
      <div className="sections">
        <section>
          <h2>Realidad</h2>
          <p>Colección, precios, variaciones, favoritos, proxies y resúmenes.</p>
        </section>
        <section>
          <h2>Ficción</h2>
          <p>Simulaciones, especulación, comparador de plataformas y chat.</p>
        </section>
      </div>
      <footer aria-live="polite">
        {error && <p className="status error">Servidor no disponible: {error}</p>}
        {health && (
          <p className="status">
            Servidor v{health.version} · base de datos{' '}
            {health.database.ok ? `lista (${health.database.migrations} migración)` : 'con errores'}{' '}
            · IA {health.aiConfigured ? 'configurada' : 'sin configurar'}
          </p>
        )}
        {!health && !error && <p className="status">Conectando con el servidor…</p>}
      </footer>
    </main>
  );
}
