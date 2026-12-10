import { describe, expect, it } from 'vitest';
import { hrefFor, parseHash, SECTIONS, sectionsOf } from '../src/routes';

describe('navegación', () => {
  it('lleva a Realidad › Buscar cartas sin hash', () => {
    const r = parseHash('');
    expect(r.mode).toBe('realidad');
    expect(r.section.id).toBe('cartas');
  });

  it('interpreta apartado y sección', () => {
    const r = parseHash('#/ficcion/comparador');
    expect(r.mode).toBe('ficcion');
    expect(r.section.code).toBe('F3');
  });

  it('una sección de otro apartado o desconocida lleva al inicio de ese apartado', () => {
    expect(parseHash('#/ficcion/coleccion').section.id).toBe('simulaciones');
    expect(parseHash('#/realidad/nada').section.id).toBe('cartas');
    expect(parseHash('#/otro/cosa').mode).toBe('realidad');
  });

  it('cubre todas las funciones de SPEC.md (R1–R8 y F1–F4)', () => {
    const codes = SECTIONS.map((s) => s.code).filter(Boolean);
    for (const c of ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'F1', 'F2', 'F3', 'F4']) {
      expect(codes).toContain(c);
    }
    expect(sectionsOf('ficcion').every((s) => s.mode === 'ficcion')).toBe(true);
  });

  it('genera enlaces que se pueden volver a interpretar', () => {
    for (const s of SECTIONS) {
      expect(parseHash(hrefFor(s.mode, s.id)).section.id).toBe(s.id);
    }
  });
});
