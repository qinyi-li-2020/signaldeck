-- Allow 'oanda' provider and assign XAUUSD (Spot Gold) & NDQ (Nasdaq-100 24/5 Index) to OANDA v20.
-- Drops the old CHECK constraint and migrates any legacy 'finnhub' rows BEFORE re-adding the constraint.

ALTER TABLE watchlist_symbols
    DROP CONSTRAINT IF EXISTS watchlist_symbols_provider_check;

UPDATE watchlist_symbols
SET provider = 'oanda',
    notes = 'Spot Gold / USD via OANDA v20 (XAU_USD · live bid/ask + M1 history)'
WHERE symbol = 'XAUUSD';

UPDATE watchlist_symbols
SET provider = 'oanda',
    display_name = 'Nasdaq-100 Index',
    notes = '24/5 Nasdaq-100 Index via OANDA v20 (NAS100_USD · live bid/ask + M1 history)'
WHERE symbol = 'NDQ';

UPDATE watchlist_symbols
SET provider = 'oanda'
WHERE provider = 'finnhub';

ALTER TABLE watchlist_symbols
    ADD CONSTRAINT watchlist_symbols_provider_check
    CHECK (provider IN ('binance', 'alpaca', 'oanda', 'unassigned'));
