-- Market Telemetry Platform: Watchlist & 1-minute historical OHLCV bars

CREATE TABLE IF NOT EXISTS watchlist_symbols (
    symbol TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    asset_class TEXT NOT NULL CHECK (asset_class IN ('crypto', 'equity', 'etf', 'commodity')),
    provider TEXT NOT NULL CHECK (provider IN ('binance', 'alpaca', 'unassigned')),
    sort_order INT NOT NULL DEFAULT 100,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS market_bars_1m (
    symbol TEXT NOT NULL,
    ts TIMESTAMPTZ NOT NULL,
    open DOUBLE PRECISION NOT NULL,
    high DOUBLE PRECISION NOT NULL,
    low DOUBLE PRECISION NOT NULL,
    close DOUBLE PRECISION NOT NULL,
    volume DOUBLE PRECISION NOT NULL DEFAULT 0,
    trade_count INT NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (symbol, ts)
);

CREATE INDEX IF NOT EXISTS idx_market_bars_1m_symbol_ts_desc ON market_bars_1m (symbol, ts DESC);

-- Seed default watchlist in user-specified order
INSERT INTO watchlist_symbols (symbol, display_name, asset_class, provider, sort_order, notes)
VALUES
    ('BTCUSDT', 'Bitcoin / USDT', 'crypto', 'binance', 10, '24/7 live spot feed via Binance'),
    ('SPY', 'SPDR S&P 500 ETF', 'etf', 'alpaca', 20, 'US ETF via Alpaca IEX'),
    ('NDQ', 'BetaShares Nasdaq 100 / NDQ', 'etf', 'alpaca', 30, 'Non-US ASX ticker (use QQQ for US Nasdaq-100 ETF)'),
    ('QQQ', 'Invesco QQQ Trust', 'etf', 'alpaca', 40, 'US Nasdaq-100 ETF via Alpaca IEX'),
    ('NVDA', 'NVIDIA Corp.', 'equity', 'alpaca', 50, 'US equity via Alpaca IEX'),
    ('AAPL', 'Apple Inc.', 'equity', 'alpaca', 60, 'US equity via Alpaca IEX'),
    ('KO', 'Coca-Cola Co.', 'equity', 'alpaca', 70, 'US equity via Alpaca IEX'),
    ('SOXX', 'iShares Semiconductor ETF', 'etf', 'alpaca', 80, 'US ETF via Alpaca IEX'),
    ('XAUUSD', 'Gold Spot / USD', 'commodity', 'unassigned', 90, 'Spot gold — awaiting FX/IBKR feed (or add GLD / PAXGUSDT)'),
    ('GOOG', 'Alphabet Inc. (Class C)', 'equity', 'alpaca', 100, 'US equity via Alpaca IEX'),
    ('AMZN', 'Amazon.com Inc.', 'equity', 'alpaca', 110, 'US equity via Alpaca IEX'),
    ('TSM', 'TSMC ADR', 'equity', 'alpaca', 120, 'US NYSE ADR via Alpaca IEX'),
    ('ASML', 'ASML Holding N.V.', 'equity', 'alpaca', 130, 'US NASDAQ equity via Alpaca IEX')
ON CONFLICT (symbol) DO NOTHING;
