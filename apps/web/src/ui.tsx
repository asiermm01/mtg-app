import type { ReactNode } from 'react';

// Componentes básicos del sistema de diseño. Documentados en docs/design-system.md.

/** Estado vacío: explica qué falta y, si se puede, qué hacer. */
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** Tarjeta de métrica: una cifra con su etiqueta y, opcionalmente, su variación. */
export function MetricCard({
  label,
  value,
  change,
  hint,
}: {
  label: string;
  value: string;
  /** Variación ya formateada, por ejemplo «+1,20 €». El signo decide el color. */
  change?: string;
  hint?: string;
}) {
  const tone = change?.startsWith('-') || change?.startsWith('−') ? 'down' : 'up';
  return (
    <div className="metric">
      <span className="metric-label">{label}</span>
      <strong className="metric-value">{value}</strong>
      {change && <span className={`metric-change ${tone}`}>{change}</span>}
      {hint && <span className="metric-hint">{hint}</span>}
    </div>
  );
}

/** Marcador de carga con la forma aproximada del contenido que viene. */
export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="skeleton" role="status" aria-busy="true" aria-label="Cargando">
      {Array.from({ length: lines }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: líneas decorativas sin identidad
        <span key={i} className="skeleton-line" />
      ))}
    </div>
  );
}

/** Contenedor de sección con título y descripción. */
export function Panel({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <header className="panel-header">
        <h2>{title}</h2>
        {description && <p className="muted">{description}</p>}
      </header>
      {children}
    </section>
  );
}
