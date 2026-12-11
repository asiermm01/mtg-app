-- APP-08: las revisiones de precios son registros inmutables.
CREATE TRIGGER price_checks_no_update BEFORE UPDATE ON price_checks
BEGIN SELECT RAISE(ABORT, 'Las revisiones de precios no se modifican'); END;
CREATE TRIGGER price_checks_no_delete BEFORE DELETE ON price_checks
BEGIN SELECT RAISE(ABORT, 'Las revisiones de precios no se borran'); END;
CREATE TRIGGER price_check_items_no_update BEFORE UPDATE ON price_check_items
BEGIN SELECT RAISE(ABORT, 'Las revisiones de precios no se modifican'); END;
CREATE TRIGGER price_check_items_no_delete BEFORE DELETE ON price_check_items
BEGIN SELECT RAISE(ABORT, 'Las revisiones de precios no se borran'); END;
CREATE INDEX IF NOT EXISTS price_check_items_card ON price_check_items (card_id, finish);
