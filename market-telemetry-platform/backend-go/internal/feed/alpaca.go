package feed

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

// US equities trade condition codes that MUST NOT set OHLC high/low/close
// because they are late-reported, average-price, or non-regular prints that create fake wicks.
var nonPriceSettingConditions = map[string]struct{}{
	"W": {}, // Average Price Trade
	"4": {}, // Derivatively Priced
	"H": {}, // Price Variation Trade
	"U": {}, // Extended Hours (Sold Out of Sequence)
	"Z": {}, // Sold (Out of Sequence)
	"C": {}, // Cash Sale
	"N": {}, // Next Day
	"R": {}, // Seller
	"M": {}, // Market Center Official Close
	"Q": {}, // Market Center Official Open
	"B": {}, // Bunched Sold Trade
	"V": {}, // Stock Option Trade
	"7": {}, // Qualified Contingent Trade
}

type AlpacaProvider struct {
	apiKey      string
	apiSecret   string
	dataFeed    string // "iex" or "sip"
	wsURL       string
	restBaseURL string
	httpClient  *http.Client
	logger      *slog.Logger

	mu       sync.RWMutex
	symbols  []string
	status   ProviderStatus
	reloadCh chan struct{}

	reconnects    atomic.Int64
	backfills     atomic.Int64
	filteredTicks atomic.Int64
	lastTickTsMs  atomic.Int64
	latencyEMA    atomic.Int64
}

func NewAlpacaProvider(apiKey, apiSecret, dataFeed, wsURL, restBaseURL string, logger *slog.Logger) *AlpacaProvider {
	st := StateConnecting
	msg := "initializing Alpaca feed"
	if apiKey == "" || apiSecret == "" {
		st = StateNotConfigured
		msg = "ALPACA_API_KEY / ALPACA_API_SECRET not set (US stocks stream inactive)"
	}
	return &AlpacaProvider{
		apiKey:      apiKey,
		apiSecret:   apiSecret,
		dataFeed:    dataFeed,
		wsURL:       wsURL,
		restBaseURL: strings.TrimRight(restBaseURL, "/"),
		httpClient:  NewPooledHTTPClient(15 * time.Second),
		logger:      logger.With("provider", "alpaca", "feed", dataFeed),
		reloadCh:    make(chan struct{}, 1),
		status: ProviderStatus{
			Provider:    ProviderAlpaca,
			State:       st,
			Message:     msg,
			UpdatedAtMs: time.Now().UnixMilli(),
		},
	}
}

func (p *AlpacaProvider) Name() ProviderName { return ProviderAlpaca }

func (p *AlpacaProvider) Status() ProviderStatus {
	p.mu.RLock()
	st := p.status
	p.mu.RUnlock()
	st.ReconnectCount = p.reconnects.Load()
	st.BackfillCount = p.backfills.Load()
	st.FilteredTicks = p.filteredTicks.Load()
	st.LastTickTsMs = p.lastTickTsMs.Load()
	st.AvgLatencyMs = p.latencyEMA.Load()
	return st
}

func (p *AlpacaProvider) creds() (apiKey, apiSecret, dataFeed, wsURL string) {
	p.mu.RLock()
	apiKey, apiSecret, dataFeed, wsURL = p.apiKey, p.apiSecret, p.dataFeed, p.wsURL
	p.mu.RUnlock()
	return
}

// UpdateCredentials hot-reloads Alpaca API credentials & feed tier without restarting the container.
func (p *AlpacaProvider) UpdateCredentials(apiKey, apiSecret, dataFeed string) {
	cleanFeed := strings.ToLower(strings.TrimSpace(dataFeed))
	if cleanFeed != "sip" {
		cleanFeed = "iex"
	}
	cleanKey := strings.TrimSpace(apiKey)
	cleanSecret := strings.TrimSpace(apiSecret)

	p.mu.Lock()
	p.apiKey = cleanKey
	p.apiSecret = cleanSecret
	p.dataFeed = cleanFeed
	p.wsURL = "wss://stream.data.alpaca.markets/v2/" + cleanFeed
	p.mu.Unlock()

	select {
	case p.reloadCh <- struct{}{}:
	default:
	}
}

// TestAlpacaCredentials validates an Alpaca API key/secret pair against Alpaca Market Data REST.
func TestAlpacaCredentials(ctx context.Context, restBaseURL, apiKey, apiSecret, dataFeed string) error {
	key := strings.TrimSpace(apiKey)
	sec := strings.TrimSpace(apiSecret)
	if key == "" || sec == "" {
		return fmt.Errorf("api_key and api_secret are required")
	}
	feedName := strings.ToLower(strings.TrimSpace(dataFeed))
	if feedName != "sip" {
		feedName = "iex"
	}
	base := strings.TrimRight(strings.TrimSpace(restBaseURL), "/")
	if base == "" {
		base = "https://data.alpaca.markets"
	}
	u := fmt.Sprintf("%s/v2/stocks/AAPL/bars/latest?feed=%s", base, url.QueryEscape(feedName))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("APCA-API-KEY-ID", key)
	req.Header.Set("APCA-API-SECRET-KEY", sec)

	client := NewPooledHTTPClient(10 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("alpaca network error: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("alpaca rejected credentials (HTTP %d — check key, secret, and %s subscription)", resp.StatusCode, strings.ToUpper(feedName))
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("alpaca returned HTTP %d", resp.StatusCode)
	}
	return nil
}

func (p *AlpacaProvider) UpdateSymbols(symbols []string) {
	clean := normalizeSymbols(symbols)
	_, _, feedName, _ := p.creds()
	// Enforce Alpaca Free IEX 30-symbol limit gracefully
	if feedName == "iex" && len(clean) > 30 {
		p.logger.Warn("truncating alpaca IEX subscription to free-tier 30-symbol cap", "requested", len(clean))
		clean = clean[:30]
	}

	p.mu.Lock()
	if equalStringSlices(p.symbols, clean) {
		p.mu.Unlock()
		return
	}
	p.symbols = clean
	p.status.SymbolsCount = len(clean)
	p.mu.Unlock()

	select {
	case p.reloadCh <- struct{}{}:
	default:
	}
}

func (p *AlpacaProvider) Start(ctx context.Context, symbols []string, cb Callbacks) {
	p.UpdateSymbols(symbols)
	go p.runLoop(ctx, cb)
}

func (p *AlpacaProvider) runLoop(ctx context.Context, cb Callbacks) {
	attempt := 0
	for {
		if ctx.Err() != nil {
			return
		}

		key, secret, feedName, _ := p.creds()
		if key == "" || secret == "" {
			p.setStatus(StateNotConfigured, "Alpaca API keys not configured — configure in Admin -> Integrations or via env/SOPS", cb)
			attempt = 0
			select {
			case <-ctx.Done():
				return
			case <-p.reloadCh:
				continue
			}
		}

		syms := p.getSymbols()
		if len(syms) == 0 {
			p.setStatus(StateStale, "no US symbols subscribed", cb)
			select {
			case <-ctx.Done():
				return
			case <-p.reloadCh:
				continue
			case <-time.After(5 * time.Second):
				continue
			}
		}

		p.backfillAll(ctx, syms, cb)

		if attempt > 0 {
			p.reconnects.Add(1)
			p.setStatus(StateReconnecting, fmt.Sprintf("reconnecting to Alpaca %s (attempt %d)", strings.ToUpper(feedName), attempt), cb)
		} else {
			p.setStatus(StateConnecting, fmt.Sprintf("connecting to Alpaca %s", strings.ToUpper(feedName)), cb)
		}

		err := p.streamOnce(ctx, syms, cb)
		if ctx.Err() != nil {
			return
		}
		if err == errSymbolsReloaded {
			attempt = 0
			continue
		}

		attempt++
		wait := BackoffDuration(attempt)
		p.logger.Warn("alpaca websocket disconnected", "err", err, "backoff", wait.String())
		p.setStatus(StateReconnecting, fmt.Sprintf("disconnected: %v (retry in %ds)", err, int(wait.Seconds())), cb)

		select {
		case <-ctx.Done():
			return
		case <-p.reloadCh:
			attempt = 0
		case <-time.After(wait):
		}
	}
}

func (p *AlpacaProvider) streamOnce(ctx context.Context, symbols []string, cb Callbacks) error {
	apiKey, apiSecret, dataFeed, wsURL := p.creds()
	if apiKey == "" || apiSecret == "" {
		return errSymbolsReloaded
	}
	dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	conn, _, err := websocket.Dial(dialCtx, wsURL, nil)
	cancel()
	if err != nil {
		return fmt.Errorf("dial alpaca: %w", err)
	}
	defer conn.CloseNow()

	conn.SetReadLimit(2 << 20)

	// 1. Wait for connected greeting
	if _, _, err := conn.Read(ctx); err != nil {
		return fmt.Errorf("read alpaca greeting: %w", err)
	}

	// 2. Authenticate
	authPayload, _ := json.Marshal(map[string]any{
		"action": "auth",
		"key":    apiKey,
		"secret": apiSecret,
	})
	if err := conn.Write(ctx, websocket.MessageText, authPayload); err != nil {
		return fmt.Errorf("write alpaca auth: %w", err)
	}

	_, authRespRaw, err := conn.Read(ctx)
	if err != nil {
		return fmt.Errorf("read alpaca auth response: %w", err)
	}
	if !strings.Contains(string(authRespRaw), `"authenticated"`) {
		return fmt.Errorf("alpaca authentication rejected (check ALPACA_API_KEY / ALPACA_API_SECRET)")
	}

	// 3. Subscribe to trades, quotes, and official 1m bars
	subPayload, _ := json.Marshal(map[string]any{
		"action": "subscribe",
		"trades": symbols,
		"quotes": symbols,
		"bars":   symbols,
	})
	if err := conn.Write(ctx, websocket.MessageText, subPayload); err != nil {
		return fmt.Errorf("write alpaca subscribe: %w", err)
	}

	p.setStatus(StateLive, fmt.Sprintf("connected to Alpaca %s (%d symbols)", strings.ToUpper(dataFeed), len(symbols)), cb)
	p.logger.Info("connected to Alpaca market data stream", "symbols", symbols)

	sessionCtx, sessionCancel := context.WithCancel(ctx)
	defer sessionCancel()

	reloadTriggered := atomic.Bool{}
	go func() {
		pingTicker := time.NewTicker(15 * time.Second)
		defer pingTicker.Stop()
		for {
			select {
			case <-sessionCtx.Done():
				return
			case <-p.reloadCh:
				reloadTriggered.Store(true)
				sessionCancel()
				return
			case <-pingTicker.C:
				pingCtx, pingCancel := context.WithTimeout(sessionCtx, 8*time.Second)
				err := conn.Ping(pingCtx)
				pingCancel()
				if err != nil {
					p.logger.Warn("alpaca ping failed", "err", err)
					sessionCancel()
					return
				}
			}
		}
	}()

	for {
		_, raw, err := conn.Read(sessionCtx)
		if err != nil {
			if reloadTriggered.Load() {
				return errSymbolsReloaded
			}
			return err
		}
		p.handleMessages(raw, cb)
	}
}

func (p *AlpacaProvider) handleMessages(raw []byte, cb Callbacks) {
	_, _, dataFeed, _ := p.creds()
	recvMs := time.Now().UnixMilli()
	var items []json.RawMessage
	if err := json.Unmarshal(raw, &items); err != nil {
		return
	}

	for _, item := range items {
		var header struct {
			Type string `json:"T"`
		}
		if err := json.Unmarshal(item, &header); err != nil {
			continue
		}

		switch header.Type {
		case "t": // Trade
			var ev struct {
				Symbol     string   `json:"S"`
				Price      float64  `json:"p"`
				Size       float64  `json:"s"`
				Timestamp  string   `json:"t"`
				Conditions []string `json:"c"`
			}
			if err := json.Unmarshal(item, &ev); err != nil || ev.Price <= 0 {
				continue
			}
			if hasFilteredCondition(ev.Conditions) {
				p.filteredTicks.Add(1)
				continue
			}
			exTsMs := parseRFC3339Ms(ev.Timestamp, recvMs)
			p.recordLatency(exTsMs, recvMs)
			if cb.OnTrade != nil {
				cb.OnTrade(TradeTick{
					Symbol:       strings.ToUpper(ev.Symbol),
					Price:        ev.Price,
					Size:         ev.Size,
					ExchangeTsMs: exTsMs,
					ReceiveTsMs:  recvMs,
					Source:       "alpaca_" + dataFeed,
				})
			}

		case "q": // Quote (Bid / Ask)
			var ev struct {
				Symbol    string  `json:"S"`
				BidPrice  float64 `json:"bp"`
				BidSize   float64 `json:"bs"`
				AskPrice  float64 `json:"ap"`
				AskSize   float64 `json:"as"`
				Timestamp string  `json:"t"`
			}
			if err := json.Unmarshal(item, &ev); err != nil {
				continue
			}
			if ev.BidPrice <= 0 && ev.AskPrice <= 0 {
				continue
			}
			exTsMs := parseRFC3339Ms(ev.Timestamp, recvMs)
			p.lastTickTsMs.Store(recvMs)
			if cb.OnQuote != nil {
				cb.OnQuote(QuoteUpdate{
					Symbol:       strings.ToUpper(ev.Symbol),
					Bid:          ev.BidPrice,
					BidSize:      ev.BidSize,
					Ask:          ev.AskPrice,
					AskSize:      ev.AskSize,
					ExchangeTsMs: exTsMs,
					ReceiveTsMs:  recvMs,
					Source:       "alpaca_" + dataFeed,
				})
			}

		case "b": // Official 1m bar
			var ev struct {
				Symbol    string  `json:"S"`
				Open      float64 `json:"o"`
				High      float64 `json:"h"`
				Low       float64 `json:"l"`
				Close     float64 `json:"c"`
				Volume    float64 `json:"v"`
				Trades    int     `json:"n"`
				Timestamp string  `json:"t"`
			}
			if err := json.Unmarshal(item, &ev); err != nil || ev.Close <= 0 {
				continue
			}
			barSec := parseRFC3339Ms(ev.Timestamp, recvMs) / 1000
			if cb.OnOfficialBar != nil {
				cb.OnOfficialBar(Bar{
					Symbol:     strings.ToUpper(ev.Symbol),
					Time:       barSec,
					Open:       ev.Open,
					High:       ev.High,
					Low:        ev.Low,
					Close:      ev.Close,
					Volume:     ev.Volume,
					TradeCount: ev.Trades,
					Source:     "alpaca_" + dataFeed,
				})
			}

		case "error":
			var ev struct {
				Code int    `json:"code"`
				Msg  string `json:"msg"`
			}
			if err := json.Unmarshal(item, &ev); err == nil {
				p.logger.Warn("alpaca stream error message", "code", ev.Code, "msg", ev.Msg)
			}
		}
	}
}

func alpacaTimeframeAndLookback(tf string) (string, time.Duration) {
	switch CanonicalTimeframe(tf) {
	case "5m":
		return "5Min", 21 * 24 * time.Hour
	case "10m":
		return "10Min", 45 * 24 * time.Hour
	case "15m":
		return "15Min", 60 * 24 * time.Hour
	case "30m":
		return "30Min", 120 * 24 * time.Hour
	case "1h":
		return "1Hour", 365 * 24 * time.Hour
	case "4h":
		return "4Hour", 3 * 365 * 24 * time.Hour
	case "1d":
		return "1Day", 5 * 365 * 24 * time.Hour
	case "1w":
		return "1Week", 10 * 365 * 24 * time.Hour
	case "1M":
		return "1Month", 20 * 365 * 24 * time.Hour
	default:
		return "1Min", 7 * 24 * time.Hour
	}
}

func (p *AlpacaProvider) FetchHistoricalBars(ctx context.Context, symbol, timeframe string, limit int, beforeUnixSec int64) ([]Bar, float64, error) {
	apiKey, apiSecret, dataFeed, _ := p.creds()
	if apiKey == "" || apiSecret == "" {
		return nil, 0, nil
	}
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	alpacaTF, lookback := alpacaTimeframeAndLookback(timeframe)

	endTime := time.Now().UTC()
	if beforeUnixSec > 0 {
		endTime = time.Unix(beforeUnixSec-1, 0).UTC()
	}
	startTime := endTime.Add(-lookback)

	u := fmt.Sprintf("%s/v2/stocks/%s/bars?timeframe=%s&start=%s&limit=%d&feed=%s&sort=desc",
		p.restBaseURL, url.PathEscape(sym), url.QueryEscape(alpacaTF), url.QueryEscape(startTime.Format(time.RFC3339)), limit, url.QueryEscape(dataFeed))
	if beforeUnixSec > 0 {
		u += "&end=" + url.QueryEscape(endTime.Format(time.RFC3339))
	}

	// Fetch snapshot prevClose in parallel (never serially!) and skip entirely when caller already has it cached
	var prevCloseCh chan float64
	if beforeUnixSec <= 0 && !ShouldSkipPrevClose(ctx) {
		prevCloseCh = make(chan float64, 1)
		go func() {
			prevCloseCh <- p.fetchSnapshotPrevClose(ctx, sym)
		}()
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("APCA-API-KEY-ID", apiKey)
	req.Header.Set("APCA-API-SECRET-KEY", apiSecret)

	resp, err := p.httpClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, 0, fmt.Errorf("alpaca bars status %d for %s", resp.StatusCode, sym)
	}

	var payload struct {
		Bars []struct {
			T string  `json:"t"`
			O float64 `json:"o"`
			H float64 `json:"h"`
			L float64 `json:"l"`
			C float64 `json:"c"`
			V float64 `json:"v"`
			N int     `json:"n"`
		} `json:"bars"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, 0, err
	}

	bars := make([]Bar, 0, len(payload.Bars))
	// Reverse from desc -> asc chronological order
	for i := len(payload.Bars) - 1; i >= 0; i-- {
		b := payload.Bars[i]
		ts, err := time.Parse(time.RFC3339, b.T)
		if err != nil {
			continue
		}
		if beforeUnixSec > 0 && ts.Unix() >= beforeUnixSec {
			continue
		}
		bars = append(bars, Bar{
			Symbol:     sym,
			Time:       ts.Unix(),
			Open:       b.O,
			High:       b.H,
			Low:        b.L,
			Close:      b.C,
			Volume:     b.V,
			TradeCount: b.N,
			Source:     "alpaca_" + dataFeed,
		})
	}

	var prevClose float64
	if prevCloseCh != nil {
		prevClose = <-prevCloseCh
	}
	return bars, prevClose, nil
}

func (p *AlpacaProvider) fetchSnapshotPrevClose(ctx context.Context, sym string) float64 {
	apiKey, apiSecret, dataFeed, _ := p.creds()
	if apiKey == "" || apiSecret == "" {
		return 0
	}
	u := fmt.Sprintf("%s/v2/stocks/%s/snapshot?feed=%s", p.restBaseURL, url.PathEscape(sym), url.QueryEscape(dataFeed))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0
	}
	req.Header.Set("APCA-API-KEY-ID", apiKey)
	req.Header.Set("APCA-API-SECRET-KEY", apiSecret)

	resp, err := p.httpClient.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0
	}
	var snap struct {
		PrevDailyBar *struct {
			C float64 `json:"c"`
		} `json:"prevDailyBar"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&snap); err != nil || snap.PrevDailyBar == nil {
		return 0
	}
	return snap.PrevDailyBar.C
}

func (p *AlpacaProvider) backfillAll(ctx context.Context, symbols []string, cb Callbacks) {
	runBounded(ctx, 4, symbols, func(sym string) {
		bars, prevClose, err := p.FetchHistoricalBars(ctx, sym, "1m", 400, 0)
		if err != nil {
			// Isolates non-US/unsupported tickers (e.g. NDQ) without disrupting other symbols
			p.logger.Warn("alpaca backfill skipped for symbol", "symbol", sym, "err", err)
			return
		}
		if prevClose > 0 && cb.OnPrevClose != nil {
			cb.OnPrevClose(sym, prevClose)
		}
		if len(bars) > 0 && cb.OnBackfillBars != nil {
			cb.OnBackfillBars(sym, bars)
			p.backfills.Add(1)
		}
	})
}

func hasFilteredCondition(conditions []string) bool {
	for _, c := range conditions {
		if _, blocked := nonPriceSettingConditions[strings.TrimSpace(c)]; blocked {
			return true
		}
	}
	return false
}

func parseRFC3339Ms(raw string, fallback int64) int64 {
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return fallback
	}
	return t.UnixMilli()
}

func (p *AlpacaProvider) recordLatency(exTsMs, recvMs int64) {
	p.lastTickTsMs.Store(recvMs)
	if exTsMs <= 0 {
		return
	}
	lat := recvMs - exTsMs
	if lat < 0 {
		lat = 0
	}
	if lat > 60000 {
		return
	}
	prev := p.latencyEMA.Load()
	if prev == 0 {
		p.latencyEMA.Store(lat)
	} else {
		p.latencyEMA.Store((prev*7 + lat*3) / 10)
	}
}

func (p *AlpacaProvider) getSymbols() []string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	out := make([]string, len(p.symbols))
	copy(out, p.symbols)
	return out
}

func (p *AlpacaProvider) setStatus(state FeedState, msg string, cb Callbacks) {
	p.mu.Lock()
	p.status.State = state
	p.status.Message = msg
	p.status.SymbolsCount = len(p.symbols)
	p.status.UpdatedAtMs = time.Now().UnixMilli()
	st := p.status
	p.mu.Unlock()

	st.ReconnectCount = p.reconnects.Load()
	st.BackfillCount = p.backfills.Load()
	st.FilteredTicks = p.filteredTicks.Load()
	st.LastTickTsMs = p.lastTickTsMs.Load()
	st.AvgLatencyMs = p.latencyEMA.Load()

	if cb.OnProviderStatus != nil {
		cb.OnProviderStatus(st)
	}
}
