package engine

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"market-telemetry-platform/backend-go/internal/feed"
)

type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

func (s *Store) ListWatchlist(ctx context.Context) ([]feed.SymbolMeta, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT symbol, display_name, asset_class, provider, sort_order, enabled, notes
		FROM watchlist_symbols
		WHERE enabled = TRUE
		ORDER BY sort_order ASC, symbol ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []feed.SymbolMeta
	for rows.Next() {
		var m feed.SymbolMeta
		var ac, prov string
		if err := rows.Scan(&m.Symbol, &m.DisplayName, &ac, &prov, &m.SortOrder, &m.Enabled, &m.Notes); err != nil {
			return nil, err
		}
		m.AssetClass = feed.AssetClass(ac)
		m.Provider = feed.ProviderName(prov)
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Store) UpsertWatchlistSymbol(ctx context.Context, m feed.SymbolMeta) (feed.SymbolMeta, error) {
	m.Symbol = strings.ToUpper(strings.TrimSpace(m.Symbol))
	if m.Symbol == "" || len(m.Symbol) > 20 {
		return feed.SymbolMeta{}, fmt.Errorf("invalid symbol")
	}
	if m.DisplayName == "" {
		m.DisplayName = m.Symbol
	}
	if m.SortOrder <= 0 {
		m.SortOrder = 200
	}
	m.Enabled = true

	_, err := s.pool.Exec(ctx, `
		INSERT INTO watchlist_symbols (symbol, display_name, asset_class, provider, sort_order, enabled, notes)
		VALUES ($1, $2, $3, $4, $5, TRUE, $6)
		ON CONFLICT (symbol) DO UPDATE SET
			display_name = EXCLUDED.display_name,
			asset_class = EXCLUDED.asset_class,
			provider = EXCLUDED.provider,
			enabled = TRUE,
			notes = EXCLUDED.notes
	`, m.Symbol, m.DisplayName, string(m.AssetClass), string(m.Provider), m.SortOrder, m.Notes)
	return m, err
}

func (s *Store) RemoveWatchlistSymbol(ctx context.Context, symbol string) error {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	tag, err := s.pool.Exec(ctx, `DELETE FROM watchlist_symbols WHERE symbol = $1`, sym)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

// UpsertBarsBatch writes dirty/completed 1-minute bars asynchronously off the hot path.
func (s *Store) UpsertBarsBatch(ctx context.Context, bars []feed.Bar) error {
	if len(bars) == 0 {
		return nil
	}
	batch := &pgx.Batch{}
	for _, b := range bars {
		if b.Symbol == "" || b.Time <= 0 || b.Close <= 0 {
			continue
		}
		batch.Queue(`
			INSERT INTO market_bars_1m (symbol, ts, open, high, low, close, volume, trade_count, source, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
			ON CONFLICT (symbol, ts) DO UPDATE SET
				open = EXCLUDED.open,
				high = GREATEST(market_bars_1m.high, EXCLUDED.high),
				low = LEAST(market_bars_1m.low, EXCLUDED.low),
				close = EXCLUDED.close,
				volume = GREATEST(market_bars_1m.volume, EXCLUDED.volume),
				trade_count = GREATEST(market_bars_1m.trade_count, EXCLUDED.trade_count),
				source = EXCLUDED.source,
				updated_at = NOW()
		`, b.Symbol, time.Unix(b.Time, 0).UTC(), b.Open, b.High, b.Low, b.Close, b.Volume, b.TradeCount, b.Source)
	}
	br := s.pool.SendBatch(ctx, batch)
	defer br.Close()
	for range bars {
		if _, err := br.Exec(); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) LoadRecentBars(ctx context.Context, symbol string, limit int) ([]feed.Bar, error) {
	if limit <= 0 || limit > 2000 {
		limit = 500
	}
	rows, err := s.pool.Query(ctx, `
		SELECT symbol, ts, open, high, low, close, volume, trade_count, source
		FROM (
			SELECT symbol, ts, open, high, low, close, volume, trade_count, source
			FROM market_bars_1m
			WHERE symbol = $1
			ORDER BY ts DESC
			LIMIT $2
		) sub
		ORDER BY ts ASC
	`, strings.ToUpper(symbol), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []feed.Bar
	for rows.Next() {
		var b feed.Bar
		var ts time.Time
		if err := rows.Scan(&b.Symbol, &ts, &b.Open, &b.High, &b.Low, &b.Close, &b.Volume, &b.TradeCount, &b.Source); err != nil {
			return nil, err
		}
		b.Time = ts.Unix()
		out = append(out, b)
	}
	return out, rows.Err()
}
