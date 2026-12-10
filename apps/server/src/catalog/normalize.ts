// Normalización de nombres para la búsqueda: "Æther Vial" -> "aether vial", "Lim-Dûl's Vault" -> "lim dul s vault".

const LIGATURES: Record<string, string> = {
  æ: 'ae',
  œ: 'oe',
  ß: 'ss',
};

export function normalizeName(input: string): string {
  return input
    .toLowerCase()
    .replace(/[æœß]/g, (ch) => LIGATURES[ch] ?? ch)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Trigramas únicos de un texto ya normalizado (igual que el tokenizador trigram de SQLite). */
export function trigrams(normalized: string): string[] {
  const set = new Set<string>();
  for (let i = 0; i + 3 <= normalized.length; i++) {
    set.add(normalized.slice(i, i + 3));
  }
  return [...set];
}

/** Coeficiente de Dice entre dos textos normalizados, a partir de sus trigramas (0 a 1). */
export function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = new Set(trigrams(b));
  if (ta.length === 0 || tb.size === 0) {
    return a === b ? 1 : 0;
  }
  let shared = 0;
  for (const t of ta) {
    if (tb.has(t)) shared++;
  }
  return (2 * shared) / (ta.length + tb.size);
}
