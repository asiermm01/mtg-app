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
  /** APP-24: una copia repetida es «venta fuerte» desde este precio (céntimos); por debajo es bulk. */
  sellStrongMinCents: 300,
  /** APP-24: precio sugerido de publicación, este porcentaje por debajo del de referencia (puntos básicos). */
  sellListDiscountBp: 300,
  /** APP-24: precio sugerido de un lote de bulk como porcentaje de su valor de referencia (puntos básicos). */
  sellBulkLotPctBp: 5000,
  /** APP-24: tamaño objetivo de los lotes de bulk (unidades). */
  sellBulkLotSize: 25,
  /** APP-20: carpeta con los CSV exportados de ManaBox (vacío: usa MANABOX_DIR del .env). */
  manaboxFolder: '' as string,
  /** APP-22: en cajas de sobres, las cartas por debajo de este precio no se venden sueltas (céntimos). */
  sealedMinSaleCents: 100,
  /** APP-22: valor neto de cada carta de bulk al abrir una caja (céntimos; 0 = no cuenta). */
  sealedBulkCardCents: 0,
  /** D1: precio de referencia y precio orientativo que se muestran siempre juntos. */
  priceViews: ['cardmarket', 'platform_avg'] as const,
} as const;

export type Settings = typeof DEFAULT_SETTINGS;
