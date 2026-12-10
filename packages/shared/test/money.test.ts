import { describe, expect, it } from 'vitest';
import {
  applyBasisPoints,
  changeBasisPoints,
  convertCents,
  formatMoney,
  toCents,
} from '../src/money.js';

describe('toCents', () => {
  it('convierte decimales a céntimos sin errores de coma flotante', () => {
    expect(toCents(12.34)).toBe(1234);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(19.99)).toBe(1999);
  });

  it('rechaza importes no finitos', () => {
    expect(() => toCents(Number.NaN)).toThrow();
  });
});

describe('applyBasisPoints', () => {
  it('calcula una comisión del 5 % sobre 12,34 €', () => {
    expect(applyBasisPoints(1234, 500)).toBe(62);
  });

  it('rechaza importes con decimales', () => {
    expect(() => applyBasisPoints(12.5, 500)).toThrow();
  });
});

describe('convertCents', () => {
  it('convierte dólares a euros con el tipo de cambio', () => {
    expect(convertCents(1000, 0.92)).toBe(920);
  });

  it('rechaza tipos de cambio no válidos', () => {
    expect(() => convertCents(1000, 0)).toThrow();
  });
});

describe('changeBasisPoints', () => {
  it('calcula la variación porcentual en puntos básicos', () => {
    expect(changeBasisPoints(1000, 1250)).toBe(2500);
    expect(changeBasisPoints(1000, 900)).toBe(-1000);
  });

  it('devuelve null si el precio de partida es cero', () => {
    expect(changeBasisPoints(0, 500)).toBeNull();
  });
});

describe('formatMoney', () => {
  it('formatea euros en español', () => {
    expect(formatMoney(123456)).toMatch(/1\.?234,56\s?€/);
  });
});
