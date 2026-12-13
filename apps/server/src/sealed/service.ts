import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Db } from '../db/connection.js';
import { downloadFile } from '../net/http.js';
import { listPlatforms, netIncome } from '../platforms/service.js';
import type { Finish } from '../prices/compute.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';
import { readSetting } from '../prices/store.js';
import { suggestedPrice } from '../sellable/service.js';
import {
  type BoosterModel,
  expectedCountsPerPack,
  packExpectedValue,
  type SimulationResult,
  simulateBoxes,
} from './model.js';

// Cajas de sobres (APP-22). Configuración de sobres: archivo de la edición de MTGJSON (licencia MIT),
// descargado solo al pulsar el botón (D9). Precio de la caja: a mano, con su fuente.

export class SealedError extends Error {}

export const mtgjsonSetUrl = (setCode: string) =>
  `https://mtgjson.com/api/v5/${encodeURIComponent(setCode.toUpperCase())}.json.gz`;

/** Sobres por caja habituales según el tipo de sobre; siempre editable. */
export const DEFAULT_PACKS: Record<string, number> = {
  play: 36,
  draft: 36,
  default: 36,
  set: 30,
  collector: 12,
  jumpstart: 24,
};

interface MtgjsonSetFile {
  meta?: { date?: string };
  data?: {
    code?: string;
    name?: string;
    releaseDate?: string;
    cards?: Array<{ uuid: string; identifiers?: { scryfallId?: string } }>;
    booster?: Record<
      string,
      {
        boosters: Array<{ contents: Record<string, number>; weight: number }>;
        boostersTotalWeight: number;
        sheets: Record<
          string,
          {
            cards: Record<string, number>;
            foil?: boolean;
            totalWeight: number;
            allowDuplicates?: boolean;
            fixed?: boolean;
          }
        >;
      }
    >;
  };
}

/** Guarda la configuración de sobres de un archivo de edición de MTGJSON ya descargado. */
export function importBoosterConfig(
  db: Db,
  file: MtgjsonSetFile,
  opts: { source: string; now?: Date },
): { setCode: string; boosters: string[]; cards: number; unmatched: number } {
  const set = file.data;
  if (!set?.code) throw new SealedError('El archivo no es una edición de MTGJSON.');
  const setCode = set.code.toLowerCase();
  const boosters = set.booster ?? {};
  if (Object.keys(boosters).length === 0)
    throw new SealedError(`MTGJSON no tiene configuración de sobres para ${set.code}.`);
  const byUuid = new Map(
    (set.cards ?? [])
      .filter((c) => c.identifiers?.scryfallId)
      .map((c) => [c.uuid, c.identifiers?.scryfallId as string]),
  );
  const exists = db.prepare('SELECT 1 FROM cards WHERE id = ?');
  const viaUuid = db.prepare('SELECT id FROM cards WHERE mtgjson_uuid = ?');
  const resolveCard = (uuid: string): string | null => {
    const s = byUuid.get(uuid);
    if (s && exists.get(s)) return s;
    return (viaUuid.get(uuid) as { id: string } | undefined)?.id ?? null;
  };
  const now = (opts.now ?? new Date()).toISOString();
  let cards = 0;
  let unmatched = 0;
  db.transaction(() => {
    db.prepare('DELETE FROM booster_configs WHERE set_code = ?').run(setCode);
    const insConfig = db.prepare(
      `INSERT INTO booster_configs (set_code, booster_name, total_weight, packs, source, data_date, downloaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insSheet = db.prepare(
      `INSERT INTO booster_sheets (set_code, booster_name, sheet_name, foil, total_weight, allow_duplicates, fixed)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insCard = db.prepare(
      `INSERT INTO booster_sheet_cards (set_code, booster_name, sheet_name, mtgjson_uuid, card_id, weight)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const [name, cfg] of Object.entries(boosters)) {
      insConfig.run(
        setCode,
        name,
        cfg.boostersTotalWeight,
        JSON.stringify(cfg.boosters),
        opts.source,
        file.meta?.date ?? null,
        now,
      );
      for (const [sheetName, sheet] of Object.entries(cfg.sheets)) {
        insSheet.run(
          setCode,
          name,
          sheetName,
          sheet.foil ? 1 : 0,
          sheet.totalWeight,
          sheet.allowDuplicates ? 1 : 0,
          sheet.fixed ? 1 : 0,
        );
        for (const [uuid, weight] of Object.entries(sheet.cards)) {
          if (!(weight > 0)) continue;
          const id = resolveCard(uuid);
          if (!id) unmatched++;
          insCard.run(setCode, name, sheetName, uuid, id, weight);
          cards++;
        }
      }
    }
  })();
  return { setCode, boosters: Object.keys(boosters), cards, unmatched };
}

/** Descarga (solo al pedirlo) el archivo de la edición de MTGJSON y guarda su configuración de sobres. */
export async function downloadBoosterConfig(
  db: Db,
  opts: { dataDir: string; setCode: string; fetchImpl?: typeof fetch },
) {
  const code = opts.setCode.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,6}$/.test(code))
    throw new SealedError('Código de edición no válido (p. ej. FDN, DSK, MH3).');
  const url = mtgjsonSetUrl(code);
  const target = resolve(opts.dataDir, 'downloads', 'mtgjson-sets', `${code}.json.gz`);
  try {
    await downloadFile(url, target, opts.fetchImpl);
  } catch (err) {
    if (!existsSync(target))
      throw new SealedError(`No se pudo descargar ${url}: ${(err as Error).message}`);
  }
  const json = JSON.parse(gunzipSync(readFileSync(target)).toString('utf8')) as MtgjsonSetFile;
  return importBoosterConfig(db, json, { source: url });
}

// ---------------------------------------------------------------------------
// Supuestos y valor de cada carta
// ---------------------------------------------------------------------------

export interface Assumptions {
  /** Cartas por debajo de este precio no se venden sueltas: cuentan como bulk. */
  minSaleCents: number;
  /** Valor neto de cada carta de bulk (0 = no se cuenta). */
  bulkCardCents: number;
  /** Precio de venta: este porcentaje por debajo de la referencia (como en Cartas vendibles). */
  listDiscountBp: number;
  platformId: string;
  boxes: number;
  seed: number;
}

export function defaultAssumptions(db: Db): Assumptions {
  return {
    minSaleCents: readSetting(db, 'sealedMinSaleCents', 100),
    bulkCardCents: readSetting(db, 'sealedBulkCardCents', 0),
    listDiscountBp: readSetting(db, 'sellListDiscountBp', 300),
    platformId: 'cardmarket',
    boxes: 10_000,
    seed: 20_261_213,
  };
}

interface CardInfo {
  name: string;
  setCode: string;
  finishes: string[];
  rarity: string;
}

export interface BoosterDetail {
  setCode: string;
  boosterName: string;
  model: BoosterModel;
  dataDate: string | null;
  downloadedAt: string;
  /** Cartas esperadas por sobre sin precio guardado (cuentan como bulk) y sin carta en el catálogo. */
  unpricedShare: number;
  unmatchedShare: number;
  cardInfo: Map<string, CardInfo & { valueCents: number; refCents: number | null; finish: Finish }>;
}

export function loadBooster(
  db: Db,
  setCode: string,
  boosterName: string,
  a: Assumptions,
): BoosterDetail {
  const cfg = db
    .prepare('SELECT * FROM booster_configs WHERE set_code = ? AND booster_name = ?')
    .get(setCode.toLowerCase(), boosterName) as
    | {
        set_code: string;
        booster_name: string;
        packs: string;
        data_date: string | null;
        downloaded_at: string;
      }
    | undefined;
  if (!cfg) throw new SealedError('Descarga antes la configuración de sobres de esa edición.');
  const platform = listPlatforms(db).find((p) => p.id === a.platformId);
  if (!platform) throw new SealedError('Plataforma desconocida.');
  const price = currentPriceGetter(db);
  const sheets = db
    .prepare('SELECT * FROM booster_sheets WHERE set_code = ? AND booster_name = ?')
    .all(cfg.set_code, cfg.booster_name) as Array<{
    sheet_name: string;
    foil: number;
    allow_duplicates: number;
    fixed: number;
  }>;
  const cardsStmt = db.prepare(
    `SELECT b.mtgjson_uuid, b.card_id, b.weight, c.name, c.set_code, c.finishes, c.rarity
     FROM booster_sheet_cards b LEFT JOIN cards c ON c.id = b.card_id
     WHERE b.set_code = ? AND b.booster_name = ? AND b.sheet_name = ?`,
  );
  const cardInfo: BoosterDetail['cardInfo'] = new Map();
  const unpricedKeys = new Set<string>();
  const unmatchedKeys = new Set<string>();
  const model: BoosterModel = { packs: JSON.parse(cfg.packs), sheets: {} };
  for (const s of sheets) {
    const rows = cardsStmt.all(cfg.set_code, cfg.booster_name, s.sheet_name) as Array<{
      mtgjson_uuid: string;
      card_id: string | null;
      weight: number;
      name: string | null;
      set_code: string | null;
      finishes: string | null;
      rarity: string | null;
    }>;
    model.sheets[s.sheet_name] = {
      foil: s.foil === 1,
      allowDuplicates: s.allow_duplicates === 1,
      fixed: s.fixed === 1,
      cards: rows.map((r) => {
        const finishes = r.finishes ? (JSON.parse(r.finishes) as string[]) : [];
        const finish: Finish = s.foil
          ? finishes.includes('foil') || !finishes.includes('etched')
            ? 'foil'
            : 'etched'
          : finishes.includes('nonfoil') || finishes.length === 0
            ? 'nonfoil'
            : (finishes[0] as Finish);
        const key = `${r.card_id ?? r.mtgjson_uuid}|${finish}`;
        let value = a.bulkCardCents;
        let ref: number | null = null;
        if (!r.card_id) unmatchedKeys.add(key);
        else {
          ref = refPrice(price(r.card_id, finish));
          if (ref === null) unpricedKeys.add(key);
          if (ref !== null && ref >= a.minSaleCents)
            value = netIncome(platform, [suggestedPrice(ref, a.listDiscountBp)]).netCents;
        }
        cardInfo.set(key, {
          name: r.name ?? `Carta fuera del catálogo (${r.mtgjson_uuid.slice(0, 8)})`,
          setCode: r.set_code ?? '',
          finishes,
          rarity: r.rarity ?? '',
          valueCents: value,
          refCents: ref,
          finish,
        });
        return { key, weight: r.weight, valueCents: value };
      }),
    };
  }
  const counts = expectedCountsPerPack(model);
  const perPack = [...counts.values()].reduce((s, n) => s + n, 0) || 1;
  const share = (keys: Set<string>) =>
    [...keys].reduce((s, k) => s + (counts.get(k) ?? 0), 0) / perPack;
  return {
    setCode: cfg.set_code,
    boosterName: cfg.booster_name,
    model,
    dataDate: cfg.data_date,
    downloadedAt: cfg.downloaded_at,
    unpricedShare: share(unpricedKeys),
    unmatchedShare: share(unmatchedKeys),
    cardInfo,
  };
}

// ---------------------------------------------------------------------------
// Cajas, fichas y ranking
// ---------------------------------------------------------------------------

export interface Box {
  id: number;
  setCode: string;
  setName: string | null;
  releaseYear: number | null;
  boosterName: string;
  name: string;
  packsPerBox: number;
  priceCents: number | null;
  priceSource: string | null;
  priceDate: string | null;
  priceHistory: Array<{ date: string; priceCents: number; source: string }>;
  configReady: boolean;
}

export function listBoxes(db: Db): Box[] {
  const rows = db
    .prepare('SELECT * FROM sealed_boxes ORDER BY set_code, booster_name')
    .all() as Array<{
    id: number;
    set_code: string;
    booster_name: string;
    name: string;
    packs_per_box: number;
  }>;
  const hist = db.prepare(
    'SELECT recorded_at, price_cents, source FROM sealed_box_prices WHERE box_id = ? ORDER BY recorded_at',
  );
  const set = db.prepare('SELECT set_name, MIN(released_at) AS rel FROM cards WHERE set_code = ?');
  const ready = db.prepare('SELECT 1 FROM booster_configs WHERE set_code = ? AND booster_name = ?');
  return rows.map((r) => {
    const h = (
      hist.all(r.id) as Array<{ recorded_at: string; price_cents: number; source: string }>
    ).map((x) => ({
      date: x.recorded_at,
      priceCents: x.price_cents,
      source: x.source,
    }));
    const last = h.at(-1);
    const s = set.get(r.set_code) as { set_name: string | null; rel: string | null };
    return {
      id: r.id,
      setCode: r.set_code,
      setName: s?.set_name ?? null,
      releaseYear: s?.rel ? Number(s.rel.slice(0, 4)) : null,
      boosterName: r.booster_name,
      name: r.name,
      packsPerBox: r.packs_per_box,
      priceCents: last?.priceCents ?? null,
      priceSource: last?.source ?? null,
      priceDate: last?.date ?? null,
      priceHistory: h,
      configReady: Boolean(ready.get(r.set_code, r.booster_name)),
    };
  });
}

export function upsertBox(
  db: Db,
  input: {
    setCode: string;
    boosterName: string;
    name?: string;
    packsPerBox?: number;
    priceCents?: number;
    priceSource?: string;
  },
  now = new Date(),
): number {
  const setCode = input.setCode.trim().toLowerCase();
  const booster = input.boosterName.trim();
  if (!setCode || !booster) throw new SealedError('Faltan la edición o el tipo de sobre.');
  const packs = input.packsPerBox ?? DEFAULT_PACKS[booster] ?? 36;
  if (!Number.isInteger(packs) || packs < 1 || packs > 1000)
    throw new SealedError('Sobres por caja no válidos.');
  if (
    input.priceCents !== undefined &&
    (!Number.isInteger(input.priceCents) || input.priceCents <= 0)
  )
    throw new SealedError('Precio no válido.');
  if (input.priceCents !== undefined && !input.priceSource?.trim())
    throw new SealedError(
      'Indica de dónde sale el precio (tienda, Cardmarket…): nada de cifras sin fuente.',
    );
  const name = input.name?.trim() || `${setCode.toUpperCase()} · caja de sobres ${booster}`;
  return db.transaction(() => {
    db.prepare(
      `INSERT INTO sealed_boxes (set_code, booster_name, name, packs_per_box, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(set_code, booster_name) DO UPDATE SET name = excluded.name, packs_per_box = excluded.packs_per_box`,
    ).run(setCode, booster, name, packs, now.toISOString());
    const id = (
      db
        .prepare('SELECT id FROM sealed_boxes WHERE set_code = ? AND booster_name = ?')
        .get(setCode, booster) as {
        id: number;
      }
    ).id;
    if (input.priceCents !== undefined)
      db.prepare(
        'INSERT INTO sealed_box_prices (box_id, recorded_at, price_cents, source) VALUES (?, ?, ?, ?)',
      ).run(id, now.toISOString(), input.priceCents, input.priceSource?.trim());
    return id;
  })();
}

export interface BoxReport {
  box: Box;
  assumptions: Assumptions;
  evPackCents: number;
  evBoxCents: number;
  simulation: SimulationResult;
  evToPrice: number | null;
  unpricedShare: number;
  unmatchedShare: number;
  topCards: Array<{
    name: string;
    setCode: string;
    finish: string;
    refCents: number | null;
    perBox: number;
    contributionCents: number;
  }>;
  dataDate: string | null;
  warnings: string[];
}

export function boxReport(db: Db, boxId: number, partial: Partial<Assumptions> = {}): BoxReport {
  const box = listBoxes(db).find((b) => b.id === boxId);
  if (!box) throw new SealedError('Caja no encontrada.');
  const a = { ...defaultAssumptions(db), ...partial };
  const detail = loadBooster(db, box.setCode, box.boosterName, a);
  const evPack = packExpectedValue(detail.model);
  const sim = simulateBoxes(detail.model, {
    packsPerBox: box.packsPerBox,
    boxes: a.boxes,
    seed: a.seed,
    boxPriceCents: box.priceCents,
  });
  const counts = expectedCountsPerPack(detail.model);
  const merged = new Map<string, BoxReport['topCards'][number]>();
  for (const [key, n] of counts) {
    const info = detail.cardInfo.get(key);
    if (!info || info.valueCents <= 0) continue;
    const perBox = n * box.packsPerBox;
    const m = merged.get(key) ?? {
      name: info.name,
      setCode: info.setCode,
      finish: info.finish,
      refCents: info.refCents,
      perBox: 0,
      contributionCents: 0,
    };
    m.perBox += perBox;
    m.contributionCents += perBox * info.valueCents;
    merged.set(key, m);
  }
  const topCards = [...merged.values()]
    .sort((x, y) => y.contributionCents - x.contributionCents)
    .slice(0, 15)
    .map((c) => ({
      ...c,
      contributionCents: Math.round(c.contributionCents),
      perBox: Math.round(c.perBox * 1000) / 1000,
    }));
  const warnings = [
    'Los precios suelen bajar en las semanas siguientes al lanzamiento de una edición: el valor de hoy puede no aguantar.',
    'Las cartas caras tienen menos compradores: venderlas todas al precio de referencia lleva tiempo.',
    'Una reimpresión o una prohibición puede hundir el precio de las cartas que más aportan.',
  ];
  if (detail.unpricedShare > 0.5)
    warnings.unshift(
      `El ${Math.round(detail.unpricedShare * 100)} % de las cartas esperadas no tiene precio guardado: solo se guardan precios de cartas de 1 € o más (D8), así que cuentan como bulk. Si no has actualizado precios, el valor sale bajo.`,
    );
  if (detail.unmatchedShare > 0.01)
    warnings.unshift(
      `El ${Math.round(detail.unmatchedShare * 100)} % de las cartas esperadas no está en el catálogo local: actualiza el catálogo.`,
    );
  if (box.priceCents === null)
    warnings.unshift('Sin precio de la caja: añádelo para calcular la probabilidad de beneficio.');
  return {
    box,
    assumptions: a,
    evPackCents: Math.round(evPack),
    evBoxCents: Math.round(evPack * box.packsPerBox),
    simulation: sim,
    evToPrice: box.priceCents
      ? Math.round((evPack * box.packsPerBox * 1000) / box.priceCents) / 1000
      : null,
    unpricedShare: detail.unpricedShare,
    unmatchedShare: detail.unmatchedShare,
    topCards,
    dataDate: detail.dataDate,
    warnings,
  };
}

export function ranking(
  db: Db,
  filters: { boosterName?: string; year?: number } = {},
  partial: Partial<Assumptions> = {},
) {
  const rows = listBoxes(db).filter(
    (b) =>
      b.configReady &&
      b.priceCents !== null &&
      (!filters.boosterName || b.boosterName === filters.boosterName) &&
      (!filters.year || b.releaseYear === filters.year),
  );
  return rows
    .map((b) => {
      const r = boxReport(db, b.id, partial);
      return {
        boxId: b.id,
        name: b.name,
        setCode: b.setCode,
        boosterName: b.boosterName,
        releaseYear: b.releaseYear,
        priceCents: b.priceCents,
        evBoxCents: r.evBoxCents,
        medianCents: r.simulation.medianCents,
        pProfit: r.simulation.pProfit ?? 0,
        evToPrice: r.evToPrice ?? 0,
      };
    })
    .sort((x, y) => y.pProfit - x.pProfit || y.evToPrice - x.evToPrice);
}

// ---------------------------------------------------------------------------
// Estimaciones guardadas (para medir su acierto)
// ---------------------------------------------------------------------------

export function saveEstimate(
  db: Db,
  boxId: number,
  horizonWeeks: 2 | 6 | 12 | 26,
  partial: Partial<Assumptions> = {},
  now = new Date(),
) {
  if (![2, 6, 12, 26].includes(horizonWeeks)) throw new SealedError('Horizonte no válido.');
  const r = boxReport(db, boxId, partial);
  if (r.box.priceCents === null || r.simulation.pProfit === null)
    throw new SealedError('Añade antes el precio de la caja.');
  return Number(
    db
      .prepare(
        `INSERT INTO sealed_estimates (box_id, created_at, horizon_weeks, due_at, box_price_cents, ev_cents, p10_cents,
           median_cents, p90_cents, p_profit, assumptions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        boxId,
        now.toISOString(),
        horizonWeeks,
        new Date(now.getTime() + horizonWeeks * 7 * 86_400_000).toISOString(),
        r.box.priceCents,
        r.evBoxCents,
        r.simulation.p10Cents,
        r.simulation.medianCents,
        r.simulation.p90Cents,
        r.simulation.pProfit,
        JSON.stringify(r.assumptions),
      ).lastInsertRowid,
  );
}

/**
 * Resuelve las estimaciones vencidas: recalcula el valor esperado con los precios de hoy y el último precio
 * de la caja. Acierto: si dije «probable beneficio» (p ≥ 0,5), ¿el valor esperado supera ahora al precio?
 */
export function resolveDueEstimates(db: Db, now = new Date()): number {
  const due = db
    .prepare(
      'SELECT id, box_id, p_profit, assumptions FROM sealed_estimates WHERE resolved_at IS NULL AND due_at <= ?',
    )
    .all(now.toISOString()) as Array<{
    id: number;
    box_id: number;
    p_profit: number;
    assumptions: string;
  }>;
  let n = 0;
  for (const e of due) {
    try {
      const a = JSON.parse(e.assumptions) as Assumptions;
      const r = boxReport(db, e.box_id, { ...a, boxes: 1 });
      if (r.box.priceCents === null) continue;
      const hit = r.evBoxCents > r.box.priceCents === e.p_profit >= 0.5 ? 1 : 0;
      db.prepare(
        'UPDATE sealed_estimates SET resolved_at = ?, outcome_ev_cents = ?, outcome_price_cents = ?, hit = ? WHERE id = ?',
      ).run(now.toISOString(), r.evBoxCents, r.box.priceCents, hit, e.id);
      n++;
    } catch {
      // Sin configuración o sin datos: se reintenta la próxima vez.
    }
  }
  return n;
}

export function listEstimates(db: Db) {
  return (
    db
      .prepare(
        `SELECT e.*, b.name FROM sealed_estimates e JOIN sealed_boxes b ON b.id = e.box_id ORDER BY e.created_at DESC`,
      )
      .all() as Array<Record<string, unknown>>
  ).map((e) => ({
    id: e.id as number,
    boxId: e.box_id as number,
    name: e.name as string,
    createdAt: e.created_at as string,
    horizonWeeks: e.horizon_weeks as number,
    dueAt: e.due_at as string,
    boxPriceCents: e.box_price_cents as number,
    evCents: e.ev_cents as number,
    pProfit: e.p_profit as number,
    resolvedAt: (e.resolved_at as string | null) ?? null,
    outcomeEvCents: (e.outcome_ev_cents as number | null) ?? null,
    outcomePriceCents: (e.outcome_price_cents as number | null) ?? null,
    hit: e.hit === null || e.hit === undefined ? null : e.hit === 1,
  }));
}

export function availableBoosters(db: Db) {
  return db
    .prepare(
      `SELECT b.set_code, b.booster_name, b.downloaded_at, b.data_date,
              (SELECT set_name FROM cards c WHERE c.set_code = b.set_code LIMIT 1) AS set_name
       FROM booster_configs b ORDER BY b.set_code, b.booster_name`,
    )
    .all() as Array<{
    set_code: string;
    booster_name: string;
    downloaded_at: string;
    data_date: string | null;
    set_name: string | null;
  }>;
}
