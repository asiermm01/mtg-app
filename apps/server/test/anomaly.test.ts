import { describe, expect, it } from 'vitest';
import { detectAnomaly, type MarketSnapshot } from '../src/movers/anomaly.js';

// Casos reales del 26/12/2026 (céntimos; EE. UU. convertido a euros de forma aproximada).
const snap = (
  trendCents: number,
  lowCents: number | null,
  avg1Cents: number | null,
  usCents: number | null,
): MarketSnapshot => ({
  trendCents,
  lowCents,
  avg1Cents,
  usCents,
  avg7Cents: null,
  avg30Cents: null,
});

describe('aviso de precio anómalo', () => {
  it('avisa si una venta suelta dispara la tendencia (Angel of Serenity foil)', () => {
    const a = detectAnomaly(snap(10682, 499, 100000, 710));
    expect(a?.lowCents).toBe(499);
    expect(a?.reasons).toEqual([
      'La tendencia es 106,82 €, pero hay copias desde 4,99 €.',
      'La media de ventas del último día es 1000,00 €: puede deberse a una sola venta muy cara.',
      'En tiendas de EE. UU. cuesta unos 7,10 €.',
    ]);
  });

  it('avisa sin venta suelta si EE. UU. está muy por debajo (Stock Up foil)', () => {
    expect(detectAnomaly(snap(764, 90, 239, 164))).not.toBeNull();
  });

  it('no avisa en subidas reales (Griselbrand tras el desbaneo)', () => {
    expect(detectAnomaly(snap(2729, 2700, 2914, 4930))).toBeNull();
    // Una copia barata suelta no basta si EE. UU. respalda el precio.
    expect(detectAnomaly(snap(2425, 900, 2033, 5085))).toBeNull();
  });

  it('no avisa si faltan datos para afirmarlo', () => {
    expect(detectAnomaly(snap(10682, null, 100000, 710))).toBeNull();
    expect(detectAnomaly(snap(1000, 100, null, null))).toBeNull();
  });
});
