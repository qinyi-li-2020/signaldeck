package feed

import (
	"context"
	"net"
	"net/http"
	"sync"
	"time"
)

type skipPrevCloseKey struct{}

// WithSkipPrevClose marks a context so FetchHistoricalBars skips its extra prevClose REST call
// when the caller already has prevClose hot in memory.
func WithSkipPrevClose(ctx context.Context) context.Context {
	return context.WithValue(ctx, skipPrevCloseKey{}, true)
}

func ShouldSkipPrevClose(ctx context.Context) bool {
	v, _ := ctx.Value(skipPrevCloseKey{}).(bool)
	return v
}

// NewPooledHTTPClient returns an HTTP/2-capable keep-alive client tuned for low-latency upstream REST calls.
func NewPooledHTTPClient(timeout time.Duration) *http.Client {
	tr := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   8 * time.Second,
			KeepAlive: 45 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          64,
		MaxIdleConnsPerHost:   16,
		MaxConnsPerHost:       24,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   8 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: tr,
	}
}

func runBounded(ctx context.Context, workers int, items []string, fn func(string)) {
	if len(items) == 0 {
		return
	}
	if workers <= 1 || len(items) == 1 {
		for _, item := range items {
			if ctx.Err() != nil {
				return
			}
			fn(item)
		}
		return
	}
	if workers > len(items) {
		workers = len(items)
	}
	ch := make(chan string, len(items))
	for _, item := range items {
		ch <- item
	}
	close(ch)

	var wg sync.WaitGroup
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		go func() {
			defer wg.Done()
			for item := range ch {
				if ctx.Err() != nil {
					return
				}
				fn(item)
			}
		}()
	}
	wg.Wait()
}

type AssetClass string

const (
	AssetCrypto    AssetClass = "crypto"
	AssetEquity    AssetClass = "equity"
	AssetETF       AssetClass = "etf"
	AssetCommodity AssetClass = "commodity"
)

type ProviderName string

const (
	ProviderBinance    ProviderName = "binance"
	ProviderAlpaca     ProviderName = "alpaca"
	ProviderOanda      ProviderName = "oanda"
	ProviderUnassigned ProviderName = "unassigned"
)

type SymbolMeta struct {
	Symbol      string       `json:"symbol"`
	DisplayName string       `json:"display_name"`
	AssetClass  AssetClass   `json:"asset_class"`
	Provider    ProviderName `json:"provider"`
	SortOrder   int          `json:"sort_order"`
	Enabled     bool         `json:"enabled"`
	Notes       string       `json:"notes"`
}

// TradeTick represents a normalized real-time trade from any upstream exchange/feed.
type TradeTick struct {
	Symbol       string
	Price        float64
	Size         float64
	ExchangeTsMs int64
	ReceiveTsMs  int64
	Source       string
}

// QuoteUpdate represents a top-of-book best bid/ask update.
type QuoteUpdate struct {
	Symbol       string
	Bid          float64
	BidSize      float64
	Ask          float64
	AskSize      float64
	ExchangeTsMs int64
	ReceiveTsMs  int64
	Source       string
}

// Bar represents an OHLCV candle (time is bar open Unix seconds UTC for lightweight-charts compatibility).
type Bar struct {
	Symbol     string  `json:"symbol"`
	Time       int64   `json:"time"` // Unix seconds (bar open, UTC)
	Open       float64 `json:"open"`
	High       float64 `json:"high"`
	Low        float64 `json:"low"`
	Close      float64 `json:"close"`
	Volume     float64 `json:"volume"`
	TradeCount int     `json:"trade_count,omitempty"`
	Source     string  `json:"source,omitempty"`
}

type FeedState string

const (
	StateLive          FeedState = "LIVE"
	StateConnecting    FeedState = "CONNECTING"
	StateReconnecting  FeedState = "RECONNECTING"
	StateStale         FeedState = "STALE"
	StateNotConfigured FeedState = "NOT_CONFIGURED"
)

type ProviderStatus struct {
	Provider       ProviderName `json:"provider"`
	State          FeedState    `json:"state"`
	Message        string       `json:"message,omitempty"`
	SymbolsCount   int          `json:"symbols_count"`
	ReconnectCount int64        `json:"reconnect_count"`
	BackfillCount  int64        `json:"backfill_count"`
	FilteredTicks  int64        `json:"filtered_ticks"`
	AvgLatencyMs   int64        `json:"avg_latency_ms"`
	LastTickTsMs   int64        `json:"last_tick_ts_ms"`
	UpdatedAtMs    int64        `json:"updated_at_ms"`
}

// Callbacks invoked by upstream FeedProviders into the Engine.
type Callbacks struct {
	OnTrade          func(TradeTick)
	OnQuote          func(QuoteUpdate)
	OnOfficialBar    func(Bar)
	OnPrevClose      func(symbol string, prevClose float64)
	OnBackfillBars   func(symbol string, bars []Bar)
	OnProviderStatus func(ProviderStatus)
}

// Provider is the pluggable upstream market feed interface (Binance, Alpaca, OANDA, future IBKR).
type Provider interface {
	Name() ProviderName
	Start(ctx context.Context, symbols []string, cb Callbacks)
	UpdateSymbols(symbols []string)
	// FetchHistoricalBars returns up to limit bars strictly before beforeUnixSec (or latest bars when beforeUnixSec <= 0).
	FetchHistoricalBars(ctx context.Context, symbol, timeframe string, limit int, beforeUnixSec int64) ([]Bar, float64, error)
	Status() ProviderStatus
}

// CanonicalTimeframe normalizes supported intervals: 1m, 5m, 10m, 30m, 1h, 4h, 1d, 1w, 1M.
func CanonicalTimeframe(tf string) string {
	switch tf {
	case "1m", "5m", "10m", "30m", "1h", "4h", "1d", "1w", "1M":
		return tf
	case "15m":
		return "15m"
	case "1week", "1W":
		return "1w"
	case "1month":
		return "1M"
	default:
		return "1m"
	}
}

// AggregateBars rolls finer bars up into larger fixed-second buckets (e.g., 5m -> 10m).
func AggregateBars(bars []Bar, bucketSec int64) []Bar {
	if bucketSec <= 0 || len(bars) == 0 {
		return bars
	}
	out := make([]Bar, 0, len(bars)/2+1)
	for _, b := range bars {
		bucket := (b.Time / bucketSec) * bucketSec
		if len(out) == 0 || out[len(out)-1].Time != bucket {
			out = append(out, Bar{
				Symbol:     b.Symbol,
				Time:       bucket,
				Open:       b.Open,
				High:       b.High,
				Low:        b.Low,
				Close:      b.Close,
				Volume:     b.Volume,
				TradeCount: b.TradeCount,
				Source:     b.Source,
			})
		} else {
			cur := &out[len(out)-1]
			if b.High > cur.High {
				cur.High = b.High
			}
			if b.Low < cur.Low {
				cur.Low = b.Low
			}
			cur.Close = b.Close
			cur.Volume += b.Volume
			cur.TradeCount += b.TradeCount
		}
	}
	return out
}

// BackoffDuration computes bounded exponential backoff with simple deterministic jitter.
func BackoffDuration(attempt int) time.Duration {
	if attempt < 0 {
		attempt = 0
	}
	secs := 1 << min(attempt, 5) // 1, 2, 4, 8, 16, 32
	if secs > 30 {
		secs = 30
	}
	jitterMs := int64((time.Now().UnixNano() / 1000) % 750)
	return time.Duration(secs)*time.Second + time.Duration(jitterMs)*time.Millisecond
}
