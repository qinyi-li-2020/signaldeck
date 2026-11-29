package intel

import (
	"context"
	"strings"
	"sync"
	"time"

	"market-telemetry-platform/backend-go/internal/feed"
)

type syncTarget struct {
	Symbol   string
	Provider feed.ProviderName
}

// benchmarkUniverse provides a curated multi-sector, supply-chain, and macro anchor set
// synced alongside the user's watchlist so cross-symbol analog search has rich coverage.
var benchmarkUniverse = []syncTarget{
	// Semiconductors & AI Supply Chain
	{Symbol: "NVDA", Provider: feed.ProviderAlpaca},
	{Symbol: "TSM", Provider: feed.ProviderAlpaca},
	{Symbol: "ASML", Provider: feed.ProviderAlpaca},
	{Symbol: "AVGO", Provider: feed.ProviderAlpaca},
	{Symbol: "AMD", Provider: feed.ProviderAlpaca},
	{Symbol: "MU", Provider: feed.ProviderAlpaca},
	{Symbol: "SOXX", Provider: feed.ProviderAlpaca},
	{Symbol: "SMH", Provider: feed.ProviderAlpaca},
	// Mega-Cap Tech & Consumer
	{Symbol: "AAPL", Provider: feed.ProviderAlpaca},
	{Symbol: "MSFT", Provider: feed.ProviderAlpaca},
	{Symbol: "GOOG", Provider: feed.ProviderAlpaca},
	{Symbol: "AMZN", Provider: feed.ProviderAlpaca},
	{Symbol: "META", Provider: feed.ProviderAlpaca},
	{Symbol: "TSLA", Provider: feed.ProviderAlpaca},
	{Symbol: "KO", Provider: feed.ProviderAlpaca},
	// Broad Indices, Sectors & Macro Anchors
	{Symbol: "SPY", Provider: feed.ProviderAlpaca},
	{Symbol: "QQQ", Provider: feed.ProviderAlpaca},
	{Symbol: "IWM", Provider: feed.ProviderAlpaca},
	{Symbol: "DIA", Provider: feed.ProviderAlpaca},
	{Symbol: "XLK", Provider: feed.ProviderAlpaca},
	{Symbol: "XLF", Provider: feed.ProviderAlpaca},
	{Symbol: "XLE", Provider: feed.ProviderAlpaca},
	{Symbol: "XLP", Provider: feed.ProviderAlpaca},
	{Symbol: "JPM", Provider: feed.ProviderAlpaca},
	{Symbol: "XOM", Provider: feed.ProviderAlpaca},
	{Symbol: "TLT", Provider: feed.ProviderAlpaca},
	{Symbol: "GLD", Provider: feed.ProviderAlpaca},
	// Crypto & 24/5 Macro Metals/Indices
	{Symbol: "BTCUSDT", Provider: feed.ProviderBinance},
	{Symbol: "ETHUSDT", Provider: feed.ProviderBinance},
	{Symbol: "SOLUSDT", Provider: feed.ProviderBinance},
	{Symbol: "XAUUSD", Provider: feed.ProviderOanda},
	{Symbol: "NDQ", Provider: feed.ProviderOanda},
}

// StartSyncLoop schedules an initial daily-bar backfill (shortly after startup so live feeds
// connect first) and refreshes the daily bar archive every 12 hours.
func (s *Service) StartSyncLoop(ctx context.Context) {
	go func() {
		select {
		case <-ctx.Done():
			return
		case <-time.After(6 * time.Second):
		}

		s.RunSync(ctx, false)

		ticker := time.NewTicker(12 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.RunSync(ctx, false)
			}
		}
	}()
}

// TriggerSyncAsync kicks off an immediate non-blocking sync if one is not already running.
func (s *Service) TriggerSyncAsync(force bool) bool {
	s.syncMu.Lock()
	if s.syncing {
		s.syncMu.Unlock()
		return false
	}
	s.syncMu.Unlock()

	go func() {
		bgCtx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()
		s.RunSync(bgCtx, force)
	}()
	return true
}

func (s *Service) RunSync(ctx context.Context, force bool) {
	s.syncMu.Lock()
	if s.syncing {
		s.syncMu.Unlock()
		return
	}
	s.syncing = true
	s.syncMu.Unlock()

	defer func() {
		s.syncMu.Lock()
		s.syncing = false
		s.lastSyncAt = time.Now().UTC()
		s.syncMu.Unlock()
	}()

	targets := s.buildSyncUniverse()
	if len(targets) == 0 {
		return
	}

	var (
		wg       sync.WaitGroup
		workCh   = make(chan syncTarget, len(targets))
		synced   int
		syncedMu sync.Mutex
	)
	for _, t := range targets {
		workCh <- t
	}
	close(workCh)

	workers := 4
	if len(targets) < workers {
		workers = len(targets)
	}
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		go func() {
			defer wg.Done()
			for t := range workCh {
				if ctx.Err() != nil {
					return
				}
				if s.syncSingleSymbol(ctx, t.Symbol, t.Provider, force) {
					syncedMu.Lock()
					synced++
					syncedMu.Unlock()
				}
			}
		}()
	}
	wg.Wait()
	s.logger.Info("market daily bar sync completed", "universe", len(targets), "updated", synced)
}

func (s *Service) buildSyncUniverse() []syncTarget {
	seen := make(map[string]struct{}, 64)
	out := make([]syncTarget, 0, 64)

	// 1. Always include all active watchlist symbols with their configured provider
	for _, snap := range s.eng.WatchlistSnapshots(true) {
		sym := strings.ToUpper(strings.TrimSpace(snap.Symbol))
		if sym == "" || snap.Provider == feed.ProviderUnassigned {
			continue
		}
		if _, dup := seen[sym]; dup {
			continue
		}
		seen[sym] = struct{}{}
		out = append(out, syncTarget{Symbol: sym, Provider: snap.Provider})
	}

	// 2. Append curated sector/macro benchmark universe
	for _, t := range benchmarkUniverse {
		if _, dup := seen[t.Symbol]; dup {
			continue
		}
		seen[t.Symbol] = struct{}{}
		out = append(out, t)
	}
	return out
}

func (s *Service) syncSingleSymbol(ctx context.Context, symbol string, provName feed.ProviderName, force bool) bool {
	prov, ok := s.providers[provName]
	if !ok || provName == feed.ProviderUnassigned {
		return false
	}

	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if !force {
		count, latestDate, err := s.store.CountDailyBarsForSymbol(ctx, sym)
		if err == nil && count >= 120 && !latestDate.IsZero() && time.Since(latestDate) < 36*time.Hour {
			return false
		}
	}

	reqCtx, cancel := context.WithTimeout(feed.WithSkipPrevClose(ctx), 15*time.Second)
	defer cancel()

	// Fetch up to 1000 daily bars (~4 years for US equities, ~2.7 years for 24/7 crypto)
	rawBars, _, err := prov.FetchHistoricalBars(reqCtx, sym, "1d", 1000, 0)
	if err != nil || len(rawBars) == 0 {
		if err != nil {
			s.logger.Debug("daily bar sync skipped symbol", "symbol", sym, "provider", provName, "err", err)
		}
		return false
	}

	daily := convertFeedBarsToDaily(sym, rawBars)
	if len(daily) == 0 {
		return false
	}
	if err := s.store.UpsertDailyBars(ctx, daily); err != nil {
		s.logger.Warn("failed to upsert daily bars", "symbol", sym, "count", len(daily), "err", err)
		return false
	}
	return true
}

func convertFeedBarsToDaily(symbol string, raw []feed.Bar) []DailyBar {
	byDate := make(map[string]DailyBar, len(raw))
	order := make([]string, 0, len(raw))
	for _, b := range raw {
		if b.Close <= 0 || b.Time <= 0 {
			continue
		}
		t := time.Unix(b.Time, 0).UTC()
		day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
		key := day.Format("2006-01-02")
		if _, exists := byDate[key]; !exists {
			order = append(order, key)
		}
		byDate[key] = DailyBar{
			Symbol: symbol,
			Date:   day,
			Open:   b.Open,
			High:   b.High,
			Low:    b.Low,
			Close:  b.Close,
			Volume: b.Volume,
			Source: b.Source,
		}
	}
	out := make([]DailyBar, 0, len(order))
	for _, k := range order {
		out = append(out, byDate[k])
	}
	return out
}
