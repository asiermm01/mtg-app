// Valores por defecto de los ajustes, según las decisiones aprobadas en SPEC.md (sección 10).

export const DEFAULT_SETTINGS = {
  /** D3: límite mensual de gasto en IA, en céntimos de euro. Al alcanzarlo se bloquean las llamadas. */
  aiMonthlyLimitCents: 200,
  /** APP-19: «claude» usa la app de Claude con el conector MCP (sin coste extra); «api» llama a la API de pago. */
  aiMode: 'claude' as 'claude' | 'api',
  /** D3: modelo por defecto para todas las funciones de IA (el más ligero). */
  aiDefaultModel: 'claude-haiku-5-5',
  /** D3: la IA nunca se ejecuta de forma automática o programada. No es configurable. */
  aiOnlyOnDirectOrder: true,
  /** D7: se resalta una carta si su cambio absoluto por unidad supera este importe, en céntimos. */
  highlightAbsChangeCents: 100,
  /** D8: solo se guardan precios de cartas cuyo precio de Cardmarket llegue a este mínimo (céntimos). */
  priceMinCents: 100,
  /** D1: precio de referencia y precio orientativo que se muestran siempre juntos. */
  priceViews: ['cardmarket', 'platform_avg'] as const,
} as const;

export type Settings = typeof DEFAULT_SETTINGS;
