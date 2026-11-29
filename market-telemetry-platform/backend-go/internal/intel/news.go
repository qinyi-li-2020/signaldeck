package intel

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"market-telemetry-platform/backend-go/internal/feed"
)

type NewsClient struct {
	mu          sync.RWMutex
	apiKey      string
	apiSecret   string
	restBaseURL string
	httpClient  *http.Client
	store       *Store
	logger      *slog.Logger
}

func NewNewsClient(apiKey, apiSecret, restBaseURL string, store *Store, logger *slog.Logger) *NewsClient {
	base := strings.TrimRight(strings.TrimSpace(restBaseURL), "/")
	if base == "" {
		base = "https://data.alpaca.markets"
	}
	return &NewsClient{
		apiKey:      strings.TrimSpace(apiKey),
		apiSecret:   strings.TrimSpace(apiSecret),
		restBaseURL: base,
		httpClient:  feed.NewPooledHTTPClient(10 * time.Second),
		store:       store,
		logger:      logger.With("component", "intel_news"),
	}
}

func (n *NewsClient) UpdateCredentials(apiKey, apiSecret string) {
	n.mu.Lock()
	n.apiKey = strings.TrimSpace(apiKey)
	n.apiSecret = strings.TrimSpace(apiSecret)
	n.mu.Unlock()
}

func (n *NewsClient) creds() (string, string) {
	n.mu.RLock()
	k, s := n.apiKey, n.apiSecret
	n.mu.RUnlock()
	return k, s
}

func (n *NewsClient) Configured() bool {
	k, s := n.creds()
	return k != "" && s != ""
}

// mapSymbolForAlpacaNews maps non-US-equity tickers to Alpaca News symbols so crypto,
// spot gold, and 24/5 index CFDs still pull high-signal market headlines.
func mapSymbolForAlpacaNews(symbol string) string {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	switch sym {
	case "XAUUSD":
		return "GLD"
	case "NDQ":
		return "QQQ"
	case "BTCUSDT", "BTCUSDC":
		return "BTCUSD"
	case "ETHUSDT", "ETHUSDC":
		return "ETHUSD"
	case "SOLUSDT", "SOLUSDC":
		return "SOLUSD"
	default:
		if strings.HasSuffix(sym, "USDT") {
			return strings.TrimSuffix(sym, "USDT") + "USD"
		}
		if strings.HasSuffix(sym, "USDC") {
			return strings.TrimSuffix(sym, "USDC") + "USD"
		}
		return sym
	}
}

// FetchForSymbol returns recent news headlines for the symbol (plus optional proxy fallback),
// backed by a 45-minute Postgres cache in market_news_cache.
func (n *NewsClient) FetchForSymbol(ctx context.Context, symbol string, limit int) []NewsItem {
	if !n.Configured() {
		return nil
	}
	if limit <= 0 || limit > 20 {
		limit = 10
	}
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if cached, fresh, err := n.store.GetCachedNews(ctx, sym, 45*time.Minute, limit); err == nil && fresh {
		return cached
	}

	querySym := mapSymbolForAlpacaNews(sym)
	items, err := n.queryAlpacaNews(ctx, querySym, limit)
	if err != nil {
		n.logger.Warn("alpaca news fetch failed", "symbol", sym, "query_symbol", querySym, "err", err)
		// Fall back to any stale cached items if available
		if stale, _, err2 := n.store.GetCachedNews(ctx, sym, 7*24*time.Hour, limit); err2 == nil {
			return stale
		}
		return nil
	}
	if len(items) > 0 {
		if err := n.store.SaveNews(ctx, sym, items); err != nil {
			n.logger.Debug("failed to cache alpaca news", "symbol", sym, "err", err)
		}
	}
	return items
}

func (n *NewsClient) queryAlpacaNews(ctx context.Context, querySymbol string, limit int) ([]NewsItem, error) {
	apiKey, apiSecret := n.creds()
	if apiKey == "" || apiSecret == "" {
		return nil, nil
	}
	u := fmt.Sprintf("%s/v1beta1/news?symbols=%s&limit=%d&sort=desc&include_content=false",
		n.restBaseURL, url.QueryEscape(querySymbol), limit)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("APCA-API-KEY-ID", apiKey)
	req.Header.Set("APCA-API-SECRET-KEY", apiSecret)

	resp, err := n.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("alpaca news status %d", resp.StatusCode)
	}

	var payload struct {
		News []struct {
			ID        any    `json:"id"`
			Headline  string `json:"headline"`
			Summary   string `json:"summary"`
			Source    string `json:"source"`
			URL       string `json:"url"`
			CreatedAt string `json:"created_at"`
		} `json:"news"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}

	out := make([]NewsItem, 0, len(payload.News))
	for _, raw := range payload.News {
		headline := strings.TrimSpace(raw.Headline)
		if headline == "" {
			continue
		}
		var idStr string
		switch v := raw.ID.(type) {
		case float64:
			idStr = strconv.FormatInt(int64(v), 10)
		case string:
			idStr = strings.TrimSpace(v)
		default:
			idStr = fmt.Sprintf("%v", v)
		}
		pubAt, err := time.Parse(time.RFC3339, raw.CreatedAt)
		if err != nil {
			pubAt = time.Now().UTC()
		}
		summary := strings.TrimSpace(raw.Summary)
		if len(summary) > 360 {
			summary = summary[:357] + "..."
		}
		out = append(out, NewsItem{
			ID:          idStr,
			Symbol:      querySymbol,
			Headline:    headline,
			Summary:     summary,
			Source:      strings.TrimSpace(raw.Source),
			URL:         strings.TrimSpace(raw.URL),
			PublishedAt: pubAt.UTC(),
		})
	}
	return out, nil
}
