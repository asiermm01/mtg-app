import type { HealthResponse } from '@mtg/shared';
import gsap from 'gsap';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fetchHealth } from './api';
import { CardSearch } from './CardSearch';
import { Chat } from './Chat';
import { Collection } from './Collection';
import { DataPanel } from './DataPanel';
import { Favorites } from './Favorites';
import { ImportCsv } from './ImportCsv';
import { JobsPanel } from './JobsPanel';
import { Movers } from './Movers';
import { Platforms } from './Platforms';
import { Proxies } from './Proxies';
import { Reviews } from './Reviews';
import { hrefFor, type Mode, parseHash, sectionsOf } from './routes';
import { Sealed } from './Sealed';
import { Sellable } from './Sellable';
import { SettingsPanel } from './Settings';
import { Simulations } from './Simulations';
import { Speculation } from './Speculation';
import { Summaries } from './Summaries';
import { Trends } from './Trends';
import { EmptyState, Skeleton } from './ui';

function useRoute() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onHash = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return route;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

const MODE_LABEL: Record<Mode, string> = { realidad: 'Realidad', ficcion: 'Ficción' };

export function App() {
  const route = useRoute();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [alertCount, setAlertCount] = useState(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previousMode = useRef<Mode>(route.mode);

  useEffect(() => {
    fetchHealth()
      .then(setHealth)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  // Latido: con el lanzador de Windows, el servidor se apaga solo cuando la ventana lleva un rato cerrada.
  useEffect(() => {
    const timer = setInterval(() => {
      fetch('/api/health').catch(() => undefined);
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.mode = route.mode;
    document.title = `${route.section.label} · ${MODE_LABEL[route.mode]} · MTG`;
  }, [route]);

  // Transición con GSAP: más marcada al cambiar de apartado, sutil entre secciones.
  // Con «reducir movimiento» activado no hay animación.
  // biome-ignore lint/correctness/useExhaustiveDependencies: se anima en cada cambio de sección
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el || prefersReducedMotion()) return;
    const modeChanged = previousMode.current !== route.mode;
    previousMode.current = route.mode;
    const tween = gsap.fromTo(
      el,
      { autoAlpha: 0, y: modeChanged ? 24 : 8 },
      { autoAlpha: 1, y: 0, duration: modeChanged ? 0.45 : 0.2, ease: 'power2.out' },
    );
    return () => {
      tween.kill();
    };
  }, [route.section.id, route.mode]);

  // En pantallas estrechas el menú es una fila con desplazamiento: se muestra la sección activa.
  // biome-ignore lint/correctness/useExhaustiveDependencies: depende solo del cambio de sección
  useEffect(() => {
    document
      .querySelector('.nav-link[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [route.section.id]);

  // Al navegar, el foco pasa al título de la sección para quien usa teclado o lector de pantalla.
  // biome-ignore lint/correctness/useExhaustiveDependencies: depende solo del cambio de sección
  useEffect(() => {
    if (window.location.hash) headingRef.current?.focus();
  }, [route.section.id]);

  // Alertas de precio que se cumplen: se consultan al cambiar de sección (sin descargas).
  // biome-ignore lint/correctness/useExhaustiveDependencies: se recalcula en cada navegación
  useEffect(() => {
    fetch('/api/alerts/triggered')
      .then((r) => (r.ok ? (r.json() as Promise<{ alerts: unknown[] }>) : { alerts: [] }))
      .then((r) => setAlertCount(r.alerts.length))
      .catch(() => setAlertCount(0));
  }, [route.section.id, refreshKey]);

  const onUpdated = useCallback(() => setRefreshKey((k) => k + 1), []);
  const { mode, section } = route;

  return (
    <div className="app">
      <a className="skip-link" href="#contenido">
        Saltar al contenido
      </a>
      <header className="topbar">
        <span className="brand">MTG</span>
        <nav aria-label="Apartados" className="mode-switch">
          {(['realidad', 'ficcion'] as Mode[]).map((m) => (
            <a
              key={m}
              href={hrefFor(m)}
              aria-current={m === mode ? 'page' : undefined}
              className="mode-tab"
            >
              {MODE_LABEL[m]}
            </a>
          ))}
        </nav>
        {alertCount > 0 && (
          <a className="alert-badge" href={hrefFor('realidad', 'favoritos')}>
            {alertCount} {alertCount === 1 ? 'alerta de precio' : 'alertas de precio'}
          </a>
        )}
        <span
          className="server-dot"
          title={health ? 'Servidor conectado' : 'Servidor sin conexión'}
        >
          <span className={health ? 'dot ok' : error ? 'dot error' : 'dot'} aria-hidden="true" />
          <span className="visually-hidden">
            {health ? 'Servidor conectado' : 'Servidor sin conexión'}
          </span>
        </span>
      </header>

      <div className="layout">
        <nav aria-label={`Secciones de ${MODE_LABEL[mode]}`} className="sidebar">
          <ul>
            {sectionsOf(mode).map((s) => (
              <li key={s.id}>
                <a
                  href={hrefFor(mode, s.id)}
                  aria-current={s.id === section.id ? 'page' : undefined}
                  className="nav-link"
                >
                  {s.code && <span className="nav-code">{s.code}</span>}
                  <span>{s.label}</span>
                  {!s.ready && <span className="nav-soon">pronto</span>}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <main id="contenido" className="content" ref={contentRef}>
          <header className="page-header">
            <p className="eyebrow">
              {MODE_LABEL[mode]}
              {section.code ? ` · ${section.code}` : ''}
            </p>
            <h1 ref={headingRef} tabIndex={-1}>
              {section.label}
            </h1>
            <p className="muted">{section.description}</p>
          </header>

          {error && (
            <p className="message error" role="alert">
              El servidor no responde ({error}). Comprueba que <code>npm run dev</code> sigue en
              marcha.
            </p>
          )}

          {!health && !error && <Skeleton lines={4} />}

          {health && section.id === 'cartas' && <CardSearch refreshKey={refreshKey} />}
          {health && section.id === 'coleccion' && <Collection />}
          {health && section.id === 'importar' && <ImportCsv />}
          {health && section.id === 'revision' && <Reviews />}
          {health && section.id === 'variaciones' && <Movers />}
          {health && section.id === 'favoritos' && <Favorites />}
          {health && section.id === 'proxies' && <Proxies />}
          {health && section.id === 'tendencias' && <Trends />}
          {health && section.id === 'resumenes' && <Summaries />}
          {health && section.id === 'vendibles' && <Sellable />}
          {health && section.id === 'comparador' && <Platforms />}
          {health && section.id === 'simulaciones' && <Simulations />}
          {health && section.id === 'especulacion' && <Speculation />}
          {health && section.id === 'chat' && <Chat />}
          {health && section.id === 'cajas' && <Sealed />}
          {health && section.id === 'datos' && (
            <>
              <DataPanel onUpdated={onUpdated} />
              <JobsPanel />
              <SettingsPanel />
            </>
          )}
          {health && !section.ready && (
            <EmptyState title="En construcción">
              Esta sección llega en una próxima tarea. Mientras tanto puedes buscar cartas y
              actualizar los datos desde Realidad.
            </EmptyState>
          )}

          {health && (
            <footer className="status">
              Servidor v{health.version} · base de datos{' '}
              {health.database.ok
                ? `lista (${health.database.migrations} migraciones)`
                : 'con errores'}{' '}
              · API de IA{' '}
              {health.aiConfigured ? 'configurada' : 'no configurada (no hace falta con Claude)'}
            </footer>
          )}
        </main>
      </div>
    </div>
  );
}
