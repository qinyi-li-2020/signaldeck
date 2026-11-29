package intel

import (
	"context"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

func (s *Store) UpsertDailyBars(ctx context.Context, bars []DailyBar) error {
	if len(bars) == 0 {
		return nil
	}
	const chunkSize = 400
	for start := 0; start < len(bars); start += chunkSize {
		end := start + chunkSize
		if end > len(bars) {
			end = len(bars)
		}
		chunk := bars[start:end]
		batch := &pgx.Batch{}
		queued := 0
		for _, b := range chunk {
			sym := strings.ToUpper(strings.TrimSpace(b.Symbol))
			if sym == "" || b.Close <= 0 || b.Date.IsZero() {
				continue
			}
			barDate := time.Date(b.Date.UTC().Year(), b.Date.UTC().Month(), b.Date.UTC().Day(), 0, 0, 0, 0, time.UTC)
			batch.Queue(`
				INSERT INTO market_daily_bars (symbol, bar_date, open, high, low, close, volume, source, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
				ON CONFLICT (symbol, bar_date) DO UPDATE SET
					open = EXCLUDED.open,
					high = EXCLUDED.high,
					low = EXCLUDED.low,
					close = EXCLUDED.close,
					volume = EXCLUDED.volume,
					source = EXCLUDED.source,
					updated_at = NOW()
			`, sym, barDate, b.Open, b.High, b.Low, b.Close, b.Volume, b.Source)
			queued++
		}
		if queued == 0 {
			continue
		}
		br := s.pool.SendBatch(ctx, batch)
		for i := 0; i < queued; i++ {
			if _, err := br.Exec(); err != nil {
				_ = br.Close()
				return err
			}
		}
		if err := br.Close(); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) LoadAllDailyBars(ctx context.Context) (map[string][]DailyBar, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT symbol, bar_date, open, high, low, close, volume, source
		FROM market_daily_bars
		ORDER BY symbol ASC, bar_date ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string][]DailyBar, 40)
	for rows.Next() {
		var b DailyBar
		if err := rows.Scan(&b.Symbol, &b.Date, &b.Open, &b.High, &b.Low, &b.Close, &b.Volume, &b.Source); err != nil {
			return nil, err
		}
		out[b.Symbol] = append(out[b.Symbol], b)
	}
	return out, rows.Err()
}

func (s *Store) CountDailyBarsForSymbol(ctx context.Context, symbol string) (int, time.Time, error) {
	var count int
	var latest *time.Time
	err := s.pool.QueryRow(ctx, `
		SELECT COUNT(*), MAX(bar_date)
		FROM market_daily_bars
		WHERE symbol = $1
	`, strings.ToUpper(strings.TrimSpace(symbol))).Scan(&count, &latest)
	if err != nil {
		return 0, time.Time{}, err
	}
	if latest == nil {
		return count, time.Time{}, nil
	}
	return count, *latest, nil
}

func (s *Store) DailyBarStats(ctx context.Context) (symbolsCount int, totalBars int, err error) {
	err = s.pool.QueryRow(ctx, `
		SELECT COUNT(DISTINCT symbol), COUNT(*)
		FROM market_daily_bars
	`).Scan(&symbolsCount, &totalBars)
	return symbolsCount, totalBars, err
}

func (s *Store) LoadAllProfiles(ctx context.Context) (map[string]SymbolProfile, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT symbol, display_name, asset_class, sector, industry, peers, macro_tags, description
		FROM symbol_profiles
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]SymbolProfile, 40)
	for rows.Next() {
		var p SymbolProfile
		if err := rows.Scan(&p.Symbol, &p.DisplayName, &p.AssetClass, &p.Sector, &p.Industry, &p.Peers, &p.MacroTags, &p.Description); err != nil {
			return nil, err
		}
		if p.Peers == nil {
			p.Peers = []string{}
		}
		if p.MacroTags == nil {
			p.MacroTags = []string{}
		}
		out[p.Symbol] = p
	}
	return out, rows.Err()
}

func (s *Store) GetCachedNews(ctx context.Context, symbol string, maxAge time.Duration, limit int) ([]NewsItem, bool, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	var latestFetch *time.Time
	if err := s.pool.QueryRow(ctx, `
		SELECT MAX(fetched_at) FROM market_news_cache WHERE symbol = $1
	`, sym).Scan(&latestFetch); err != nil {
		return nil, false, err
	}
	if latestFetch == nil || time.Since(*latestFetch) > maxAge {
		return nil, false, nil
	}

	rows, err := s.pool.Query(ctx, `
		SELECT id, symbol, headline, summary, source, url, published_at
		FROM market_news_cache
		WHERE symbol = $1
		ORDER BY published_at DESC
		LIMIT $2
	`, sym, limit)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()

	items := make([]NewsItem, 0, limit)
	for rows.Next() {
		var item NewsItem
		if err := rows.Scan(&item.ID, &item.Symbol, &item.Headline, &item.Summary, &item.Source, &item.URL, &item.PublishedAt); err != nil {
			return nil, false, err
		}
		items = append(items, item)
	}
	return items, true, rows.Err()
}

func (s *Store) SaveNews(ctx context.Context, symbol string, items []NewsItem) error {
	if len(items) == 0 {
		return nil
	}
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	batch := &pgx.Batch{}
	queued := 0
	for _, it := range items {
		if strings.TrimSpace(it.ID) == "" || strings.TrimSpace(it.Headline) == "" {
			continue
		}
		batch.Queue(`
			INSERT INTO market_news_cache (id, symbol, headline, summary, source, url, published_at, fetched_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
			ON CONFLICT (id) DO UPDATE SET
				headline = EXCLUDED.headline,
				summary = EXCLUDED.summary,
				source = EXCLUDED.source,
				url = EXCLUDED.url,
				published_at = EXCLUDED.published_at,
				fetched_at = NOW()
		`, sym+":"+it.ID, sym, it.Headline, it.Summary, it.Source, it.URL, it.PublishedAt)
		queued++
	}
	if queued == 0 {
		return nil
	}
	br := s.pool.SendBatch(ctx, batch)
	defer br.Close()
	for i := 0; i < queued; i++ {
		if _, err := br.Exec(); err != nil {
			return err
		}
	}
	return nil
}
