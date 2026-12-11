-- APP-14: las operaciones simuladas y sus evaluaciones no se editan; solo se anotan (trade_notes).
CREATE TRIGGER simulated_trades_no_update BEFORE UPDATE ON simulated_trades
BEGIN SELECT RAISE(ABORT, 'Las operaciones simuladas no se modifican: añade una nota'); END;
CREATE TRIGGER simulated_trades_no_delete BEFORE DELETE ON simulated_trades
BEGIN SELECT RAISE(ABORT, 'Las operaciones simuladas no se borran'); END;
CREATE TRIGGER trade_evaluations_no_update BEFORE UPDATE ON trade_evaluations
BEGIN SELECT RAISE(ABORT, 'Las evaluaciones no se modifican'); END;
CREATE TRIGGER trade_evaluations_no_delete BEFORE DELETE ON trade_evaluations
BEGIN SELECT RAISE(ABORT, 'Las evaluaciones no se borran'); END;
