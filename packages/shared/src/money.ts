// Utilidades de dinero. Regla de SPEC.md: todo importe en céntimos enteros.
// Las comisiones se expresan en puntos básicos (100 bp = 1 %).

export type Currency = 'EUR' | 'USD';

/** Lanza un error si el valor no es un número entero seguro. */
function assertInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${name} debe ser un entero en céntimos, recibido: ${value}`);
  }
}

/** Convierte un importe decimal (por ejemplo 12.34) a céntimos (1234). */
export function toCents(amount: number): number {
  if (!Number.isFinite(amount)) {
    throw new TypeError(`Importe no válido: ${amount}`);
  }
  return Math.round(amount * 100);
}

/** Aplica un porcentaje expresado en puntos básicos y redondea al céntimo. */
export function applyBasisPoints(cents: number, basisPoints: number): number {
  assertInteger(cents, 'cents');
  assertInteger(basisPoints, 'basisPoints');
  return Math.round((cents * basisPoints) / 10_000);
}

/** Convierte céntimos de una moneda a otra con un tipo de cambio (1 origen = rate destino). */
export function convertCents(cents: number, rate: number): number {
  assertInteger(cents, 'cents');
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new RangeError(`Tipo de cambio no válido: ${rate}`);
  }
  return Math.round(cents * rate);
}

/** Variación porcentual entre dos importes, en puntos básicos. Devuelve null si no hay base. */
export function changeBasisPoints(fromCents: number, toCentsValue: number): number | null {
  assertInteger(fromCents, 'fromCents');
  assertInteger(toCentsValue, 'toCents');
  if (fromCents === 0) return null;
  return Math.round(((toCentsValue - fromCents) * 10_000) / fromCents);
}

/** Formatea céntimos para mostrar, por defecto en euros y formato español. */
export function formatMoney(cents: number, currency: Currency = 'EUR', locale = 'es-ES'): string {
  assertInteger(cents, 'cents');
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100);
}
