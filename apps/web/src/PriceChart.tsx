import { formatMoney } from '@mtg/shared';
import { type KeyboardEvent, type PointerEvent, useId, useState } from 'react';

// Gráfico de precio: las dos series de D1 (Cardmarket y media de plataformas) por día.
// Se usa con ratón (pasar por encima), teclado (flechas) y lector de pantalla (tabla de datos).

export interface PricePoint {
  date: string;
  cardmarketCents: number | null;
  platformAvgCents: number | null;
}

const W = 560;
const H = 200;
const PAD_BASE = { top: 12, right: 12, bottom: 24 };

function shortDate(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('es-ES', {
    day: 'numeric',
    month: 'short',
  });
}

function money(cents: number | null): string {
  return cents === null ? '—' : formatMoney(cents);
}

export function PriceChart({ points, caption }: { points: PricePoint[]; caption?: string }) {
  const [active, setActive] = useState<number | null>(null);
  const titleId = useId();
  if (points.length < 2) return null;

  const values = points
    .flatMap((p) => [p.cardmarketCents, p.platformAvgCents])
    .filter((v): v is number => v !== null);
  if (values.length === 0) return null;
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const span = rawMax - rawMin || Math.max(rawMax * 0.1, 10);
  const min = Math.max(0, rawMin - span * 0.1);
  const max = rawMax + span * 0.1;

  const ticks = [max, (max + min) / 2, min];
  // El margen izquierdo crece con la etiqueta más larga (p. ej. «10.371,60 €»).
  const longest = Math.max(...ticks.map((t) => formatMoney(Math.round(t)).length));
  const PAD = { ...PAD_BASE, left: Math.max(56, longest * 7 + 12) };
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (i / (points.length - 1)) * innerW;
  const y = (v: number) => PAD.top + innerH - ((v - min) / (max - min)) * innerH;

  const path = (key: 'cardmarketCents' | 'platformAvgCents') => {
    let d = '';
    let pen = false;
    points.forEach((p, i) => {
      const v = p[key];
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };

  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - PAD.left) / innerW) * (points.length - 1));
    setActive(Math.min(points.length - 1, Math.max(0, i)));
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = points.length - 1;
    if (e.key === 'ArrowRight') setActive((a) => Math.min(last, (a ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? last + 1) - 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(last);
    else return;
    e.preventDefault();
  };

  const point = active === null ? null : (points[active] ?? null);
  const readout = point
    ? `${shortDate(point.date)}: Cardmarket ${money(point.cardmarketCents)}, media ${money(point.platformAvgCents)}`
    : (caption ?? `Últimos ${points.length} días`);

  return (
    <figure className="price-chart">
      <figcaption id={titleId} className="chart-legend">
        <span className="legend-item cardmarket">Cardmarket</span>
        <span className="legend-item average">Media de plataformas</span>
        <span className="chart-readout">{readout}</span>
      </figcaption>
      <div
        className="chart-area"
        role="slider"
        tabIndex={0}
        aria-labelledby={titleId}
        aria-valuemin={0}
        aria-valuemax={points.length - 1}
        aria-valuenow={active ?? points.length - 1}
        aria-valuetext={readout}
        onPointerMove={onPointer}
        onPointerLeave={() => setActive(null)}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
              <text className="axis" x={PAD.left - 8} y={y(t) + 4} textAnchor="end">
                {formatMoney(Math.round(t))}
              </text>
            </g>
          ))}
          <text className="axis" x={PAD.left} y={H - 6}>
            {shortDate(points[0]?.date ?? '')}
          </text>
          <text className="axis" x={W - PAD.right} y={H - 6} textAnchor="end">
            {shortDate(points.at(-1)?.date ?? '')}
          </text>
          <path className="series average" d={path('platformAvgCents')} />
          <path className="series cardmarket" d={path('cardmarketCents')} />
          {point && active !== null && (
            <g>
              <line
                className="cursor"
                x1={x(active)}
                x2={x(active)}
                y1={PAD.top}
                y2={H - PAD.bottom}
              />
              {point.cardmarketCents !== null && (
                <circle
                  className="marker cardmarket"
                  cx={x(active)}
                  cy={y(point.cardmarketCents)}
                  r={4}
                />
              )}
              {point.platformAvgCents !== null && (
                <circle
                  className="marker average"
                  cx={x(active)}
                  cy={y(point.platformAvgCents)}
                  r={4}
                />
              )}
            </g>
          )}
        </svg>
      </div>
      <details className="chart-data">
        <summary>Ver datos del gráfico</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Día</th>
              <th scope="col">Cardmarket</th>
              <th scope="col">Media de plataformas</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: puede haber dos puntos con la misma fecha
              <tr key={i}>
                <td>{shortDate(p.date)}</td>
                <td>{money(p.cardmarketCents)}</td>
                <td>{money(p.platformAvgCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
