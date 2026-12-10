-- Decisión D8 revisada (10/12/2026): solo se guardan precios de cartas que valgan al menos 1 €
-- en Cardmarket (o en la media de plataformas si no hay precio de Cardmarket), salvo las que sigo.
-- Decisión D9: no hay descargas automáticas; los datos se actualizan solo cuando lo pido.

DELETE FROM settings WHERE key = 'historyMinCents';
INSERT INTO settings (key, value) VALUES ('priceMinCents', '100')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;

-- Limpia el historial ya guardado que queda por debajo del nuevo mínimo.
DELETE FROM price_history
WHERE COALESCE(cardmarket_cents, platform_avg_cents, 0) < 100
  AND card_key NOT IN (
    SELECT k.key FROM card_keys k
    WHERE k.card_id IN (
      SELECT card_id FROM collection_items
      UNION SELECT card_id FROM favorites
      UNION SELECT preferred_card_id FROM proxy_wishlist WHERE preferred_card_id IS NOT NULL
      UNION SELECT c.id FROM proxy_wishlist p JOIN cards c ON c.oracle_id = p.oracle_id
    )
  );
