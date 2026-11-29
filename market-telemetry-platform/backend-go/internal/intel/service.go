package intel

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"market-telemetry-platform/backend-go/internal/engine"
	"market-telemetry-platform/backend-go/internal/feed"
)

type Service struct {
	store     *Store
	eng       *engine.Engine
	providers map[feed.ProviderName]feed.Provider
	news      *NewsClient
	logger    *slog.Logger

	syncMu     sync.RWMutex
	syncing    bool
	lastSyncAt time.Time
}

func NewService(
	pool *pgxpool.Pool,
	eng *engine.Engine,
	providers []feed.Provider,
	alpacaKey, alpacaSecret, alpacaRestURL string,
	logger *slog.Logger,
) *Service {
	store := NewStore(pool)
	pm := make(map[feed.ProviderName]feed.Provider, len(providers))
	for _, p := range providers {
		pm[p.Name()] = p
	}
	return &Service{
		store:     store,
		eng:       eng,
		providers: pm,
		news:      NewNewsClient(alpacaKey, alpacaSecret, alpacaRestURL, store, logger),
		logger:    logger.With("component", "intel"),
	}
}

func (s *Service) UpdateAlpacaCredentials(apiKey, apiSecret string) {
	if s.news != nil {
		s.news.UpdateCredentials(apiKey, apiSecret)
	}
}

func (s *Service) SyncStatus(ctx context.Context) SyncStatus {
	syms, total, _ := s.store.DailyBarStats(ctx)
	s.syncMu.RLock()
	st := SyncStatus{
		Syncing:      s.syncing,
		SymbolsCount: syms,
		TotalBars:    total,
	}
	if !s.lastSyncAt.IsZero() {
		st.LastSyncAt = s.lastSyncAt.Format(time.RFC3339)
	}
	s.syncMu.RUnlock()
	return st
}

// AnalyzeSymbol computes the full deterministic quantitative intelligence packet for a symbol:
// 30d/window metrics & regime, top-K historical analogs across the universe, empirical forward
// return distributions (+5d/+14d/+30d), peer & macro relative strength, and cached Alpaca news.
func (s *Service) AnalyzeSymbol(
	ctx context.Context,
	symbol string,
	providerHint feed.ProviderName,
	assetClassHint feed.AssetClass,
	window int,
	topK int,
	scope string,
	includeUSLive bool,
) (SymbolIntelResponse, error) {
	started := time.Now()
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if window < 10 || window > 90 {
		window = 30
	}
	if topK < 3 || topK > 16 {
		topK = 8
	}
	if scope != "related" {
		scope = "all"
	}

	// Ensure target symbol has fresh daily bars on demand (handles newly added or ad-hoc preview symbols)
	if providerHint == "" || providerHint == feed.ProviderUnassigned {
		if meta, ok := s.eng.GetSymbolMeta(sym); ok {
			providerHint = meta.Provider
			if assetClassHint == "" {
				assetClassHint = meta.AssetClass
			}
		} else if strings.HasSuffix(sym, "USDT") || strings.HasSuffix(sym, "USDC") {
			providerHint = feed.ProviderBinance
			assetClassHint = feed.AssetCrypto
		} else {
			providerHint = feed.ProviderAlpaca
			if assetClassHint == "" {
				assetClassHint = feed.AssetEquity
			}
		}
	}

	if count, latest, err := s.store.CountDailyBarsForSymbol(ctx, sym); err == nil {
		if count < window+35 || latest.IsZero() || time.Since(latest) > 36*time.Hour {
			s.syncSingleSymbol(ctx, sym, providerHint, true)
		}
	}

	// Load daily bar universe + profiles + news concurrently
	var (
		universe map[string][]DailyBar
		profiles map[string]SymbolProfile
		news     []NewsItem
		uErr     error
		pErr     error
		wg       sync.WaitGroup
	)
	wg.Add(3)
	go func() {
		defer wg.Done()
		universe, uErr = s.store.LoadAllDailyBars(ctx)
	}()
	go func() {
		defer wg.Done()
		profiles, pErr = s.store.LoadAllProfiles(ctx)
	}()
	go func() {
		defer wg.Done()
		news = s.news.FetchForSymbol(ctx, sym, 10)
	}()
	wg.Wait()

	if uErr != nil {
		return SymbolIntelResponse{}, uErr
	}
	if pErr != nil {
		profiles = map[string]SymbolProfile{}
	}

	// If guest user (no US market data entitlement), restrict comparison universe to crypto only
	if !includeUSLive {
		filtered := make(map[string][]DailyBar)
		for k, v := range universe {
			prof := resolveProfile(k, profiles)
			if prof.AssetClass == "crypto" {
				filtered[k] = v
			}
		}
		universe = filtered
	}

	// If universe is still cold (e.g., very first request right after boot), kick off background sync
	if len(universe) < 5 {
		s.TriggerSyncAsync(false)
	}

	targetProfile := resolveProfile(sym, profiles)
	if meta, ok := s.eng.GetSymbolMeta(sym); ok && targetProfile.DisplayName == sym && meta.DisplayName != "" {
		targetProfile.DisplayName = meta.DisplayName
		if targetProfile.AssetClass == "" {
			targetProfile.AssetClass = string(meta.AssetClass)
		}
	}

	targetBars := universe[sym]
	targetMetrics := ComputeTargetMetrics(sym, targetProfile, targetBars, window)
	analogs, outcomeSummary := FindHistoricalAnalogs(sym, targetBars, targetProfile, universe, profiles, window, topK, scope)
	peers := ComputePeerComparisons(sym, targetBars, targetProfile, universe, profiles)

	if news == nil {
		news = []NewsItem{}
	}

	return SymbolIntelResponse{
		Target:         targetMetrics,
		Scope:          scope,
		Analogs:        analogs,
		OutcomeSummary: outcomeSummary,
		Peers:          peers,
		News:           news,
		NewsConfigured: s.news.Configured(),
		Sync:           s.SyncStatus(ctx),
		ComputedMs:     time.Since(started).Milliseconds(),
	}, nil
}

// AnalyzeWatchlistRisk evaluates 30-day correlation crowding, sector breakdown, and macro factor overlap.
func (s *Service) AnalyzeWatchlistRisk(ctx context.Context, includeUSLive bool) (WatchlistRiskResponse, error) {
	started := time.Now()
	snaps := s.eng.WatchlistSnapshots(includeUSLive)
	symbols := make([]string, 0, len(snaps))
	for _, snap := range snaps {
		if !includeUSLive && snap.AssetClass != feed.AssetCrypto {
			continue
		}
		symbols = append(symbols, snap.Symbol)
	}

	universe, err := s.store.LoadAllDailyBars(ctx)
	if err != nil {
		return WatchlistRiskResponse{}, err
	}
	profiles, err := s.store.LoadAllProfiles(ctx)
	if err != nil {
		profiles = map[string]SymbolProfile{}
	}

	resp := ComputeWatchlistRisk(symbols, universe, profiles)
	resp.Sync = s.SyncStatus(ctx)
	resp.ComputedMs = time.Since(started).Milliseconds()
	return resp, nil
}
