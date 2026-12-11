import type { Db } from '../db/connection.js';
import { currentPriceGetter, refPrice } from '../prices/current.js';

// Alertas de precio (APP-10 y APP-11). Se evalúan con los precios ya guardados, al consultarlas.
// Tipos: variación porcentual desde una referencia, bajar de un precio o superar un precio.

export type AlertKind = 'change_pct' | 'below_price' | 'above_price';
export type AlertTarget = 'favorite' | 'proxy';

export interface AlertRow {
  id: number;
  targetType: AlertTarget;
  targetRef: string;
  kind: AlertKind;
  /** % entero para change_pct; céntimos para los precios. */
  threshold: number;
  active: boolean;
  lastTriggeredAt: string | null;
}

/**
 * ¿Salta la alerta? `reference` es el precio al añadir el favorito (para change_pct).
 * change_pct salta si la variación absoluta llega al umbral, al alza o a la baja.
 */
export function alertTriggered(
  kind: AlertKind,
  threshold: number,
  current: number | null,
  reference: number | null,
): boolean {
  if (current === null) return false;
  if (kind === 'below_price') return current <= threshold;
  if (kind === 'above_price') return current >= threshold;
  if (reference === null || reference <= 0) return false;
  return (Math.abs(current - reference) / reference) * 100 >= threshold;
}

export class AlertError extends Error {}

export function createAlert(
  db: Db,
  input: { targetType: AlertTarget; targetRef: string; kind: AlertKind; threshold: number },
): number {
  if (!['favorite', 'proxy'].includes(input.targetType))
    throw new AlertError('Tipo de alerta no válido.');
  if (!['change_pct', 'below_price', 'above_price'].includes(input.kind))
    throw new AlertError('Tipo de alerta no válido.');
  if (!Number.isInteger(input.threshold) || input.threshold <= 0) {
    throw new AlertError('El umbral debe ser un número entero mayor que 0.');
  }
  return Number(
    db
      .prepare(
        'INSERT INTO alerts (target_type, target_ref, kind, threshold, active) VALUES (?, ?, ?, ?, 1)',
      )
      .run(input.targetType, input.targetRef, input.kind, input.threshold).lastInsertRowid,
  );
}

export function deleteAlert(db: Db, id: number): boolean {
  return db.prepare('DELETE FROM alerts WHERE id = ?').run(id).changes > 0;
}

export function alertsFor(db: Db, targetType: AlertTarget, targetRef: string): AlertRow[] {
  return (
    db
      .prepare('SELECT * FROM alerts WHERE target_type = ? AND target_ref = ? ORDER BY id')
      .all(targetType, targetRef) as Array<{
      id: number;
      target_type: AlertTarget;
      target_ref: string;
      kind: AlertKind;
      threshold: number;
      active: number;
      last_triggered_at: string | null;
    }>
  ).map((r) => ({
    id: r.id,
    targetType: r.target_type,
    targetRef: r.target_ref,
    kind: r.kind,
    threshold: r.threshold,
    active: r.active === 1,
    lastTriggeredAt: r.last_triggered_at,
  }));
}

export interface TriggeredAlert extends AlertRow {
  name: string;
  currentCents: number;
  referenceCents: number | null;
  link: string;
}

/** Proxies: precio de la edición preferida o, si no hay, de la edición normal más barata. */
export function proxyPriceCard(db: Db, proxyId: number): { cardId: string; name: string } | null {
  const p = db
    .prepare('SELECT oracle_id, preferred_card_id FROM proxy_wishlist WHERE id = ?')
    .get(proxyId) as { oracle_id: string; preferred_card_id: string | null } | undefined;
  if (!p) return null;
  const row = p.preferred_card_id
    ? (db.prepare('SELECT id, name FROM cards WHERE id = ?').get(p.preferred_card_id) as
        | { id: string; name: string }
        | undefined)
    : (db
        .prepare(
          `SELECT c.id, c.name FROM cards c
           LEFT JOIN card_keys k ON k.card_id = c.id
           LEFT JOIN price_history ph ON ph.card_key = k.key AND ph.finish = 0
             AND ph.day = (SELECT MAX(day) FROM price_history p2 WHERE p2.card_key = k.key AND p2.finish = 0)
           WHERE c.oracle_id = ? AND c.layout NOT IN ('token', 'double_faced_token', 'art_series', 'emblem')
           ORDER BY COALESCE(ph.cardmarket_cents, ph.platform_avg_cents) IS NULL,
                    COALESCE(ph.cardmarket_cents, ph.platform_avg_cents), c.released_at DESC
           LIMIT 1`,
        )
        .get(p.oracle_id) as { id: string; name: string } | undefined);
  return row ? { cardId: row.id, name: row.name } : null;
}

/** Evalúa todas las alertas activas; anota la primera vez que salta cada una. */
export function evaluateAlerts(db: Db): TriggeredAlert[] {
  const price = currentPriceGetter(db);
  const all = db.prepare('SELECT * FROM alerts WHERE active = 1 ORDER BY id').all() as Array<{
    id: number;
    target_type: AlertTarget;
    target_ref: string;
    kind: AlertKind;
    threshold: number;
    last_triggered_at: string | null;
  }>;
  const mark = db.prepare(
    'UPDATE alerts SET last_triggered_at = ? WHERE id = ? AND last_triggered_at IS NULL',
  );
  const reset = db.prepare('UPDATE alerts SET last_triggered_at = NULL WHERE id = ?');
  const now = new Date().toISOString();
  const triggered: TriggeredAlert[] = [];
  for (const a of all) {
    let name: string | null = null;
    let current: number | null = null;
    let reference: number | null = null;
    let link = '#/realidad/favoritos';
    if (a.target_type === 'favorite') {
      const [cardId, finish] = a.target_ref.split('|') as [string, 'nonfoil' | 'foil' | 'etched'];
      const fav = db
        .prepare(
          'SELECT f.price_at_add_cents, c.name FROM favorites f JOIN cards c ON c.id = f.card_id WHERE f.card_id = ? AND f.finish = ?',
        )
        .get(cardId, finish) as { price_at_add_cents: number | null; name: string } | undefined;
      if (!fav) continue;
      name = fav.name;
      current = refPrice(price(cardId, finish));
      reference = fav.price_at_add_cents;
    } else {
      const card = proxyPriceCard(db, Number(a.target_ref));
      if (!card) continue;
      name = card.name;
      current = refPrice(price(card.cardId, 'nonfoil'));
      link = '#/realidad/proxies';
    }
    if (alertTriggered(a.kind, a.threshold, current, reference)) {
      mark.run(now, a.id);
      triggered.push({
        id: a.id,
        targetType: a.target_type,
        targetRef: a.target_ref,
        kind: a.kind,
        threshold: a.threshold,
        active: true,
        lastTriggeredAt: a.last_triggered_at ?? now,
        name,
        currentCents: current as number,
        referenceCents: reference,
        link,
      });
    } else if (a.last_triggered_at) {
      // Si deja de cumplirse, vuelve a quedar armada para la próxima vez.
      reset.run(a.id);
    }
  }
  return triggered;
}
