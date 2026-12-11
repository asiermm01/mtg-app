-- APP-16: tarifas de plataformas editables. Ninguna tarifa vive en el código: se siembran aquí
-- con su fuente y fecha de verificación, y se editan desde la app.
ALTER TABLE platforms ADD COLUMN commission_cap_cents INTEGER;          -- tope de comisión por artículo
ALTER TABLE platforms ADD COLUMN tax_bp INTEGER NOT NULL DEFAULT 0;     -- impuestos que quiera descontar
ALTER TABLE platforms ADD COLUMN price_source TEXT;                     -- fuente de precio esperado (price_sources.id)
ALTER TABLE platforms ADD COLUMN price_type TEXT NOT NULL DEFAULT 'retail';
ALTER TABLE platforms ADD COLUMN price_factor_bp INTEGER NOT NULL DEFAULT 10000; -- % del precio de referencia que espero cobrar

INSERT INTO platforms (id, name, currency, commission_bp, fixed_fee_cents, payment_fee_bp, payment_fixed_cents,
  shipping_cents, usable_from_spain, notes, source_url, verified_at, commission_cap_cents, tax_bp, price_source,
  price_type, price_factor_bp) VALUES
 ('cardmarket', 'Cardmarket (vendedor particular)', 'EUR', 500, 0, 0, 0, 0, 1,
  'Comisión del 5 % sobre el valor del artículo, con tope de 100 € por artículo. El envío lo paga el comprador; pon aquí tu coste si no lo repercutes.',
  'https://help.cardmarket.com', '2026-12-11', 10000, 0, 'cardmarket_guide', 'trend', 10000),
 ('ebay', 'eBay España (particular)', 'EUR', 0, 0, 0, 0, 0, 1,
  'eBay indica 0 % de comisión por venta para particulares del EEE; una calculadora externa da 11,5 %. Verifica en ebay.es antes de fiarte. Precio esperado estimado con Cardmarket.',
  'https://export.ebay.com/sea-en/fees-regulations-policies/seller-fees/selling-fees-for-managed-payments-sellers/', '2026-12-11', NULL, 0, 'cardmarket_guide', 'trend', 10000),
 ('cardkingdom_buylist', 'Card Kingdom (recompra)', 'USD', 0, 0, 0, 0, 0, 0,
  'Paga el precio de recompra (30 % más en crédito de tienda). Los envíos internacionales deben ir con aranceles pagados (DDP) a EE. UU.: poco práctico desde España.',
  'https://www.cardkingdom.com/purchasing/how_to_sell', '2026-12-11', NULL, 0, 'mtgjson_cardkingdom', 'buylist', 10000),
 ('tcgplayer', 'TCGplayer (vendedor nivel 1-4)', 'USD', 1075, 0, 250, 30, 0, 0,
  '10,75 % de comisión + 2,5 % y 0,30 $ por transacción. Pensado para vendedores con base en EE. UU.: no práctico desde España.',
  'https://help.tcgplayer.com/hc/en-us/articles/201357836-Fees', '2026-12-11', NULL, 0, 'mtgjson_tcgplayer', 'retail', 10000),
 ('local', 'Venta local (en mano)', 'EUR', 0, 0, 0, 0, 0, 1,
  'Sin comisiones ni envío. Por defecto espero cobrar el 80 % del precio de Cardmarket; ajústalo.',
  NULL, '2026-12-11', NULL, 0, 'cardmarket_guide', 'trend', 8000)
ON CONFLICT(id) DO NOTHING;
