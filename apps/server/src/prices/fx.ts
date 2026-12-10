import type { Db } from '../db/connection.js';

// Tipos de cambio de referencia del Banco Central Europeo (base EUR).
// Se guardan como base EUR, quote USD: 1 EUR = rate USD.
export const ECB_90D_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';

export interface FxRate {
  date: string;
  usdPerEur: number;
}

/** Extrae los tipos EUR→USD de un XML del BCE (diario o histórico). */
export function parseEcbXml(xml: string): FxRate[] {
  const rates: FxRate[] = [];
  const dayBlock = /<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']\s*>([\s\S]*?)<\/Cube>/g;
  for (const match of xml.matchAll(dayBlock)) {
    const [, date, body] = match;
    const usd = body?.match(/currency=["']USD["']\s+rate=["']([\d.]+)["']/);
    if (date && usd?.[1]) {
      const rate = Number(usd[1]);
      if (Number.isFinite(rate) && rate > 0) rates.push({ date, usdPerEur: rate });
    }
  }
  return rates;
}

export function saveFxRates(db: Db, rates: FxRate[]): number {
  const insert = db.prepare(
    `INSERT INTO fx_rates (date, base, quote, rate) VALUES (?, 'EUR', 'USD', ?)
     ON CONFLICT(date, base, quote) DO UPDATE SET rate = excluded.rate`,
  );
  db.transaction(() => {
    for (const r of rates) insert.run(r.date, r.usdPerEur);
  })();
  return rates.length;
}

/**
 * Tipo de cambio aplicable a una fecha: el de ese día o el último publicado antes
 * (el BCE no publica en fines de semana ni festivos). Como máximo 7 días atrás.
 */
export function usdPerEurOn(db: Db, date: string): number | null {
  const row = db
    .prepare(
      `SELECT rate FROM fx_rates
       WHERE base = 'EUR' AND quote = 'USD' AND date <= ? AND date >= date(?, '-7 days')
       ORDER BY date DESC LIMIT 1`,
    )
    .get(date, date) as { rate: number } | undefined;
  return row?.rate ?? null;
}

/** Convierte céntimos de dólar a céntimos de euro. */
export function usdCentsToEur(cents: number, usdPerEur: number): number {
  return Math.round(cents / usdPerEur);
}
