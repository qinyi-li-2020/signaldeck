package feed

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
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

type BinanceProvider struct {
	wsBaseURL   string
	restBaseURL string
	httpClient  *http.Client
	logger      *slog.Logger

	mu       sync.RWMutex
	symbols  []string
	status   ProviderStatus
	reloadCh chan struct{}

	reconnects   atomic.Int64
	backfills    atomic.Int64
	lastTickTsMs atomic.Int64
	latencyEMA   atomic.Int64
}

func NewBinanceProvider(wsBaseURL, restBaseURL string, logger *slog.Logger) *BinanceProvider {
	return &BinanceProvider{
		wsBaseURL:   strings.TrimRight(wsBaseURL, "/"),
		restBaseURL: strings.TrimRight(restBaseURL, "/"),
		httpClient:  NewPooledHTTPClient(12 * time.Second),
		logger:      logger.With("provider", "binance"),
		reloadCh:    make(chan struct{}, 1),
		status: ProviderStatus{
			Provider:    ProviderBinance,
			State:       StateConnecting,
			UpdatedAtMs: time.Now().UnixMilli(),
		},
	}
}

func (p *BinanceProvider) Name() ProviderName { return ProviderBinance }

func (p *BinanceProvider) Status() ProviderStatus {
	p.mu.RLock()
	st := p.status
	p.mu.RUnlock()
	st.ReconnectCount = p.reconnects.Load()
	st.BackfillCount = p.backfills.Load()
	st.LastTickTsMs = p.lastTickTsMs.Load()
	st.AvgLatencyMs = p.latencyEMA.Load()
	return st
}

func (p *BinanceProvider) UpdateSymbols(symbols []string) {
	clean := normalizeSymbols(symbols)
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

func (p *BinanceProvider) Start(ctx context.Context, symbols []string, cb Callbacks) {
	p.UpdateSymbols(symbols)
	go p.runLoop(ctx, cb)
}

func (p *BinanceProvider) runLoop(ctx context.Context, cb Callbacks) {
	attempt := 0
	for {
		if ctx.Err() != nil {
			return
		}

		syms := p.getSymbols()
		if len(syms) == 0 {
			p.setStatus(StateStale, "no binance symbols subscribed", cb)
			select {
			case <-ctx.Done():
				return
			case <-p.reloadCh:
				continue
			case <-time.After(5 * time.Second):
				continue
			}
		}

		// Initial / reconnect REST backfill so there are never blank holes
		p.backfillAll(ctx, syms, cb)

		if attempt > 0 {
			p.reconnects.Add(1)
			p.setStatus(StateReconnecting, fmt.Sprintf("reconnecting (attempt %d)", attempt), cb)
		} else {
			p.setStatus(StateConnecting, "connecting to Binance stream", cb)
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
		p.logger.Warn("binance websocket disconnected, backing off", "err", err, "backoff", wait.String())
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

var errSymbolsReloaded = fmt.Errorf("symbols reloaded")

func (p *BinanceProvider) streamOnce(ctx context.Context, symbols []string, cb Callbacks) error {
	var streams []string
	for _, s := range symbols {
		low := strings.ToLower(s)
		streams = append(streams, low+"@trade", low+"@bookTicker")
	}
	streamURL := fmt.Sprintf("%s?streams=%s", p.wsBaseURL, strings.Join(streams, "/"))

	dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	conn, _, err := websocket.Dial(dialCtx, streamURL, nil)
	cancel()
	if err != nil {
		return fmt.Errorf("dial binance: %w", err)
	}
	defer conn.CloseNow()

	conn.SetReadLimit(1 << 20) // 1 MiB
	p.setStatus(StateLive, fmt.Sprintf("streaming %d crypto symbol(s)", len(symbols)), cb)
	p.logger.Info("connected to Binance combined stream", "symbols", symbols)

	sessionCtx, sessionCancel := context.WithCancel(ctx)
	defer sessionCancel()

	// Watchdog: ping every 15s + cancel if symbols change or data stalls for >30s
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
					p.logger.Warn("binance ping failed", "err", err)
					sessionCancel()
					return
				}
				lastTick := p.lastTickTsMs.Load()
				if lastTick > 0 && time.Now().UnixMilli()-lastTick > 30000 {
					p.setStatus(StateStale, "no ticks received in 30s; reconnecting", cb)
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
		p.handleMessage(raw, cb)
	}
}

type binanceCombinedEnvelope struct {
	Stream string          `json:"stream"`
	Data   json.RawMessage `json:"data"`
}

type binanceTradeEvent struct {
	EventType string `json:"e"`
	EventTime int64  `json:"E"`
	Symbol    string `json:"s"`
	Price     string `json:"p"`
	Qty       string `json:"q"`
	TradeTime int64  `json:"T"`
}

type binanceBookTickerEvent struct {
	Symbol string `json:"s"`
	Bid    string `json:"b"`
	BidQty string `json:"B"`
	Ask    string `json:"a"`
	AskQty string `json:"A"`
}

func (p *BinanceProvider) handleMessage(raw []byte, cb Callbacks) {
	recvMs := time.Now().UnixMilli()
	var env binanceCombinedEnvelope
	if err := json.Unmarshal(raw, &env); err != nil || env.Stream == "" {
		return
	}

	if strings.HasSuffix(env.Stream, "@trade") {
		var ev binanceTradeEvent
		if err := json.Unmarshal(env.Data, &ev); err != nil {
			return
		}
		price, err1 := strconv.ParseFloat(ev.Price, 64)
		qty, err2 := strconv.ParseFloat(ev.Qty, 64)
		if err1 != nil || err2 != nil || price <= 0 {
			return
		}
		exTs := ev.TradeTime
		if exTs <= 0 {
			exTs = ev.EventTime
		}
		p.recordLatency(exTs, recvMs)
		if cb.OnTrade != nil {
			cb.OnTrade(TradeTick{
				Symbol:       strings.ToUpper(ev.Symbol),
				Price:        price,
				Size:         qty,
				ExchangeTsMs: exTs,
				ReceiveTsMs:  recvMs,
				Source:       string(ProviderBinance),
			})
		}
		return
	}

	if strings.HasSuffix(env.Stream, "@bookTicker") {
		var ev binanceBookTickerEvent
		if err := json.Unmarshal(env.Data, &ev); err != nil {
			return
		}
		bid, err1 := strconv.ParseFloat(ev.Bid, 64)
		ask, err2 := strconv.ParseFloat(ev.Ask, 64)
		bidSz, _ := strconv.ParseFloat(ev.BidQty, 64)
		askSz, _ := strconv.ParseFloat(ev.AskQty, 64)
		if err1 != nil || err2 != nil || bid <= 0 || ask <= 0 {
			return
		}
		p.lastTickTsMs.Store(recvMs)
		if cb.OnQuote != nil {
			cb.OnQuote(QuoteUpdate{
				Symbol:       strings.ToUpper(ev.Symbol),
				Bid:          bid,
				BidSize:      bidSz,
				Ask:          ask,
				AskSize:      askSz,
				ExchangeTsMs: recvMs,
				ReceiveTsMs:  recvMs,
				Source:       string(ProviderBinance),
			})
		}
	}
}

func (p *BinanceProvider) FetchHistoricalBars(ctx context.Context, symbol, timeframe string, limit int, beforeUnixSec int64) ([]Bar, float64, error) {
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	tf := CanonicalTimeframe(timeframe)

	// Binance supports 1m, 5m, 15m, 30m, 1h, 4h, 1d, 1w, 1M natively; build 10m cleanly from 5m
	reqInterval := tf
	reqLimit := limit
	aggregateTo10m := false
	if tf == "10m" {
		reqInterval = "5m"
		reqLimit = min(limit*2, 1000)
		aggregateTo10m = true
	}

	u := fmt.Sprintf("%s/api/v3/klines?symbol=%s&interval=%s&limit=%d", p.restBaseURL, url.QueryEscape(sym), url.QueryEscape(reqInterval), reqLimit)
	if beforeUnixSec > 0 {
		u += fmt.Sprintf("&endTime=%d", (beforeUnixSec-1)*1000)
	}

	var prevCloseCh chan float64
	if beforeUnixSec <= 0 && !ShouldSkipPrevClose(ctx) {
		prevCloseCh = make(chan float64, 1)
		go func() {
			prevCloseCh <- p.fetch24hOpenPrice(ctx, sym)
		}()
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, 0, err
	}
	resp, err := p.httpClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, 0, fmt.Errorf("binance klines status %d for %s (%s)", resp.StatusCode, sym, reqInterval)
	}

	var rows [][]any
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return nil, 0, err
	}

	bars := make([]Bar, 0, len(rows))
	for _, r := range rows {
		if len(r) < 6 {
			continue
		}
		openMs, ok := toInt64(r[0])
		if !ok {
			continue
		}
		barSec := openMs / 1000
		if beforeUnixSec > 0 && barSec >= beforeUnixSec {
			continue
		}
		o, errO := toFloat64(r[1])
		h, errH := toFloat64(r[2])
		l, errL := toFloat64(r[3])
		c, errC := toFloat64(r[4])
		v, errV := toFloat64(r[5])
		if errO != nil || errH != nil || errL != nil || errC != nil || errV != nil {
			continue
		}
		trades := 0
		if len(r) > 8 {
			if tc, ok := toInt64(r[8]); ok {
				trades = int(tc)
			}
		}
		bars = append(bars, Bar{
			Symbol:     sym,
			Time:       barSec,
			Open:       o,
			High:       h,
			Low:        l,
			Close:      c,
			Volume:     v,
			TradeCount: trades,
			Source:     string(ProviderBinance),
		})
	}

	if aggregateTo10m {
		bars = AggregateBars(bars, 600)
		if beforeUnixSec > 0 {
			filtered := bars[:0]
			for _, b := range bars {
				if b.Time < beforeUnixSec {
					filtered = append(filtered, b)
				}
			}
			bars = filtered
		}
		if len(bars) > limit {
			bars = bars[len(bars)-limit:]
		}
	}

	var prevClose float64
	if prevCloseCh != nil {
		prevClose = <-prevCloseCh
	}
	return bars, prevClose, nil
}

func (p *BinanceProvider) fetch24hOpenPrice(ctx context.Context, sym string) float64 {
	u := fmt.Sprintf("%s/api/v3/ticker/24hr?symbol=%s", p.restBaseURL, url.QueryEscape(sym))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0
	}
	resp, err := p.httpClient.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0
	}
	var payload struct {
		OpenPrice string `json:"openPrice"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return 0
	}
	v, _ := strconv.ParseFloat(payload.OpenPrice, 64)
	return v
}

func (p *BinanceProvider) backfillAll(ctx context.Context, symbols []string, cb Callbacks) {
	runBounded(ctx, 4, symbols, func(sym string) {
		bars, prevClose, err := p.FetchHistoricalBars(ctx, sym, "1m", 500, 0)
		if err != nil {
			p.logger.Warn("binance backfill failed", "symbol", sym, "err", err)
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

func (p *BinanceProvider) recordLatency(exTsMs, recvMs int64) {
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

func (p *BinanceProvider) getSymbols() []string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	out := make([]string, len(p.symbols))
	copy(out, p.symbols)
	return out
}

func (p *BinanceProvider) setStatus(state FeedState, msg string, cb Callbacks) {
	p.mu.Lock()
	p.status.State = state
	p.status.Message = msg
	p.status.SymbolsCount = len(p.symbols)
	p.status.UpdatedAtMs = time.Now().UnixMilli()
	st := p.status
	p.mu.Unlock()

	st.ReconnectCount = p.reconnects.Load()
	st.BackfillCount = p.backfills.Load()
	st.LastTickTsMs = p.lastTickTsMs.Load()
	st.AvgLatencyMs = p.latencyEMA.Load()

	if cb.OnProviderStatus != nil {
		cb.OnProviderStatus(st)
	}
}

func normalizeSymbols(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		clean := strings.ToUpper(strings.TrimSpace(s))
		if clean == "" {
			continue
		}
		if _, ok := seen[clean]; ok {
			continue
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	return out
}

func equalStringSlices(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func toInt64(v any) (int64, bool) {
	switch x := v.(type) {
	case float64:
		return int64(x), true
	case int64:
		return x, true
	case string:
		n, err := strconv.ParseInt(x, 10, 64)
		return n, err == nil
	default:
		return 0, false
	}
}

func toFloat64(v any) (float64, error) {
	switch x := v.(type) {
	case float64:
		return x, nil
	case string:
		return strconv.ParseFloat(x, 64)
	default:
		return 0, fmt.Errorf("unexpected type %T", v)
	}
}
