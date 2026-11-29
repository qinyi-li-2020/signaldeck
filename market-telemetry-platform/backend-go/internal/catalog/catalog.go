package catalog

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"market-telemetry-platform/backend-go/internal/engine"
	"market-telemetry-platform/backend-go/internal/feed"
)

type Item struct {
	Symbol         string            `json:"symbol"`
	DisplayName    string            `json:"display_name"`
	AssetClass     feed.AssetClass   `json:"asset_class"`
	Provider       feed.ProviderName `json:"provider"`
	Exchange       string            `json:"exchange,omitempty"`
	MarketTimezone string            `json:"market_timezone"`
}

type Service struct {
	binanceREST   string
	alpacaTrade   string
	alpacaKey     string
	alpacaSecret  string
	oandaREST     string
	oandaToken    string
	oandaAccount  string
	httpClient    *http.Client
	logger        *slog.Logger

	mu          sync.RWMutex
	items       []Item
	lastRefresh time.Time
	refreshing  bool
}

type Config struct {
	BinanceRESTURL  string
	AlpacaTradeURL  string
	AlpacaAPIKey    string
	AlpacaAPISecret string
	OandaRESTURL    string
	OandaAPIToken   string
	OandaAccountID  string
	OandaEnv        string
}

func New(cfg Config, logger *slog.Logger) *Service {
	oandaREST := strings.TrimRight(strings.TrimSpace(cfg.OandaRESTURL), "/")
	if oandaREST == "" {
		if strings.ToLower(strings.TrimSpace(cfg.OandaEnv)) == "live" {
			oandaREST = "https://api-fxtrade.oanda.com"
		} else {
			oandaREST = "https://api-fxpractice.oanda.com"
		}
	}
	alpacaTrade := strings.TrimRight(strings.TrimSpace(cfg.AlpacaTradeURL), "/")
	if alpacaTrade == "" {
		alpacaTrade = "https://paper-api.alpaca.markets"
	}

	return &Service{
		binanceREST:  strings.TrimRight(strings.TrimSpace(cfg.BinanceRESTURL), "/"),
		alpacaTrade:  alpacaTrade,
		alpacaKey:    strings.TrimSpace(cfg.AlpacaAPIKey),
		alpacaSecret: strings.TrimSpace(cfg.AlpacaAPISecret),
		oandaREST:    oandaREST,
		oandaToken:   strings.TrimSpace(cfg.OandaAPIToken),
		oandaAccount: strings.TrimSpace(cfg.OandaAccountID),
		httpClient:   &http.Client{Timeout: 20 * time.Second},
		logger:       logger.With("component", "catalog"),
	}
}

// UpdateCredentials hot-reloads Alpaca & OANDA credentials used for catalog symbol discovery.
func (s *Service) UpdateCredentials(alpacaKey, alpacaSecret, oandaToken, oandaAccount, oandaEnv string) {
	oandaREST := "https://api-fxpractice.oanda.com"
	if strings.ToLower(strings.TrimSpace(oandaEnv)) == "live" {
		oandaREST = "https://api-fxtrade.oanda.com"
	}
	s.mu.Lock()
	s.alpacaKey = strings.TrimSpace(alpacaKey)
	s.alpacaSecret = strings.TrimSpace(alpacaSecret)
	s.oandaToken = strings.TrimSpace(oandaToken)
	s.oandaAccount = strings.TrimSpace(oandaAccount)
	s.oandaREST = oandaREST
	s.mu.Unlock()
}

// Start warms the catalog in the background and refreshes every 24 hours.
func (s *Service) Start(ctx context.Context) {
	go func() {
		s.Refresh(ctx)
		ticker := time.NewTicker(24 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.Refresh(ctx)
			}
		}
	}()
}

func (s *Service) Refresh(ctx context.Context) {
	s.mu.Lock()
	if s.refreshing {
		s.mu.Unlock()
		return
	}
	s.refreshing = true
	s.mu.Unlock()

	defer func() {
		s.mu.Lock()
		s.refreshing = false
		s.mu.Unlock()
	}()

	var (
		wg      sync.WaitGroup
		itemsMu sync.Mutex
		merged  []Item
	)

	add := func(list []Item) {
		itemsMu.Lock()
		merged = append(merged, list...)
		itemsMu.Unlock()
	}

	wg.Add(3)
	go func() {
		defer wg.Done()
		list, err := s.fetchBinance(ctx)
		if err != nil {
			s.logger.Warn("catalog binance fetch failed", "err", err)
			return
		}
		add(list)
	}()

	go func() {
		defer wg.Done()
		list, err := s.fetchAlpaca(ctx)
		if err != nil {
			s.logger.Warn("catalog alpaca fetch failed", "err", err)
			return
		}
		add(list)
	}()

	go func() {
		defer wg.Done()
		list, err := s.fetchOanda(ctx)
		if err != nil {
			s.logger.Warn("catalog oanda fetch failed", "err", err)
			return
		}
		add(list)
	}()

	wg.Wait()

	if len(merged) == 0 {
		return
	}

	// Deduplicate by provider+symbol
	seen := make(map[string]struct{}, len(merged))
	deduped := make([]Item, 0, len(merged))
	for _, it := range merged {
		key := string(it.Provider) + "|" + it.Symbol
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		deduped = append(deduped, it)
	}

	s.mu.Lock()
	s.items = deduped
	s.lastRefresh = time.Now()
	s.mu.Unlock()
	s.logger.Info("refreshed symbol catalog", "count", len(deduped))
}

func (s *Service) Search(ctx context.Context, query, assetClass, provider string, limit int) []Item {
	if limit <= 0 || limit > 60 {
		limit = 35
	}

	s.mu.RLock()
	items := s.items
	stale := len(items) == 0 || time.Since(s.lastRefresh) > 24*time.Hour
	s.mu.RUnlock()

	if stale {
		go s.Refresh(context.Background())
		if len(items) == 0 {
			// Wait briefly for initial load on first query
			refreshCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
			s.Refresh(refreshCtx)
			cancel()
			s.mu.RLock()
			items = s.items
			s.mu.RUnlock()
		}
	}

	q := strings.ToLower(strings.TrimSpace(query))
	acFilter := strings.ToLower(strings.TrimSpace(assetClass))
	provFilter := strings.ToLower(strings.TrimSpace(provider))

	type scored struct {
		item  Item
		score int
	}
	var matches []scored

	for _, it := range items {
		if provFilter != "" && string(it.Provider) != provFilter {
			continue
		}
		if acFilter != "" {
			if acFilter == "us" {
				if it.AssetClass != feed.AssetEquity && it.AssetClass != feed.AssetETF {
					continue
				}
			} else if string(it.AssetClass) != acFilter {
				continue
			}
		}

		score := 100
		if q != "" {
			symLow := strings.ToLower(it.Symbol)
			nameLow := strings.ToLower(it.DisplayName)
			switch {
			case symLow == q:
				score = 0
			case strings.HasPrefix(symLow, q):
				score = 10 + len(symLow)
			case strings.Contains(symLow, q):
				score = 40 + len(symLow)
			case strings.HasPrefix(nameLow, q):
				score = 60
			case strings.Contains(nameLow, q):
				score = 80
			default:
				continue
			}
		}
		matches = append(matches, scored{item: it, score: score})
	}

	sort.Slice(matches, func(i, j int) bool {
		if matches[i].score != matches[j].score {
			return matches[i].score < matches[j].score
		}
		if len(matches[i].item.Symbol) != len(matches[j].item.Symbol) {
			return len(matches[i].item.Symbol) < len(matches[j].item.Symbol)
		}
		return matches[i].item.Symbol < matches[j].item.Symbol
	})

	if len(matches) > limit {
		matches = matches[:limit]
	}
	out := make([]Item, len(matches))
	for i, m := range matches {
		out[i] = m.item
	}
	return out
}

func (s *Service) fetchBinance(ctx context.Context) ([]Item, error) {
	u := s.binanceREST + "/api/v3/exchangeInfo?permissions=SPOT"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("binance exchangeInfo HTTP %d", resp.StatusCode)
	}

	var payload struct {
		Symbols []struct {
			Symbol     string `json:"symbol"`
			Status     string `json:"status"`
			BaseAsset  string `json:"baseAsset"`
			QuoteAsset string `json:"quoteAsset"`
		} `json:"symbols"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}

	out := make([]Item, 0, 500)
	for _, sym := range payload.Symbols {
		if sym.Status != "TRADING" {
			continue
		}
		if sym.QuoteAsset != "USDT" && sym.QuoteAsset != "USDC" {
			continue
		}
		out = append(out, Item{
			Symbol:         strings.ToUpper(sym.Symbol),
			DisplayName:    sym.BaseAsset + " / " + sym.QuoteAsset,
			AssetClass:     feed.AssetCrypto,
			Provider:       feed.ProviderBinance,
			Exchange:       "BINANCE",
			MarketTimezone: engine.MarketTimezoneFor(feed.ProviderBinance, feed.AssetCrypto, sym.Symbol),
		})
	}
	return out, nil
}

func (s *Service) fetchAlpaca(ctx context.Context) ([]Item, error) {
	s.mu.RLock()
	apiKey, apiSecret := s.alpacaKey, s.alpacaSecret
	s.mu.RUnlock()
	if apiKey == "" || apiSecret == "" {
		return nil, nil
	}
	u := s.alpacaTrade + "/v2/assets?status=active&asset_class=us_equity"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("APCA-API-KEY-ID", apiKey)
	req.Header.Set("APCA-API-SECRET-KEY", apiSecret)

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("alpaca assets HTTP %d", resp.StatusCode)
	}

	var assets []struct {
		Symbol   string `json:"symbol"`
		Name     string `json:"name"`
		Exchange string `json:"exchange"`
		Tradable bool   `json:"tradable"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&assets); err != nil {
		return nil, err
	}

	out := make([]Item, 0, len(assets))
	for _, a := range assets {
		if !a.Tradable || a.Symbol == "" || strings.Contains(a.Symbol, "/") {
			continue
		}
		ac := feed.AssetEquity
		nameUp := strings.ToUpper(a.Name)
		if strings.Contains(nameUp, "ETF") || strings.Contains(nameUp, "TRUST") || strings.Contains(nameUp, "INDEX FUND") {
			ac = feed.AssetETF
		}
		out = append(out, Item{
			Symbol:         strings.ToUpper(a.Symbol),
			DisplayName:    strings.TrimSpace(a.Name),
			AssetClass:     ac,
			Provider:       feed.ProviderAlpaca,
			Exchange:       a.Exchange,
			MarketTimezone: engine.MarketTimezoneFor(feed.ProviderAlpaca, ac, a.Symbol),
		})
	}
	return out, nil
}

func (s *Service) fetchOanda(ctx context.Context) ([]Item, error) {
	s.mu.RLock()
	oandaToken, oandaAccount, oandaREST := s.oandaToken, s.oandaAccount, s.oandaREST
	s.mu.RUnlock()
	if oandaToken == "" || oandaAccount == "" {
		return nil, nil
	}
	u := fmt.Sprintf("%s/v3/accounts/%s/instruments", oandaREST, url.PathEscape(oandaAccount))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+oandaToken)

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("oanda instruments HTTP %d", resp.StatusCode)
	}

	var payload struct {
		Instruments []struct {
			Name        string `json:"name"`
			Type        string `json:"type"`
			DisplayName string `json:"displayName"`
		} `json:"instruments"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}

	out := make([]Item, 0, len(payload.Instruments))
	for _, inst := range payload.Instruments {
		sym := strings.ReplaceAll(strings.ToUpper(inst.Name), "_", "")
		if inst.Name == "NAS100_USD" {
			sym = "NDQ"
		}
		ac := feed.AssetCommodity
		if inst.Type == "CFD" && (strings.Contains(inst.Name, "100") || strings.Contains(inst.Name, "500") || strings.Contains(inst.Name, "30") || strings.Contains(inst.Name, "225") || strings.Contains(inst.Name, "200")) {
			ac = feed.AssetETF
		}
		out = append(out, Item{
			Symbol:         sym,
			DisplayName:    strings.TrimSpace(inst.DisplayName),
			AssetClass:     ac,
			Provider:       feed.ProviderOanda,
			Exchange:       "OANDA",
			MarketTimezone: engine.MarketTimezoneFor(feed.ProviderOanda, ac, sym),
		})
	}
	return out, nil
}
