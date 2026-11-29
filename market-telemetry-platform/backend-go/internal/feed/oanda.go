package feed

import (
	"bufio"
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
)

type OandaProvider struct {
	apiToken     string
	accountID    string
	restBaseURL  string
	streamURL    string
	env          string
	restClient   *http.Client
	streamClient *http.Client
	logger       *slog.Logger

	mu       sync.RWMutex
	symbols  []string
	status   ProviderStatus
	reloadCh chan struct{}

	reconnects   atomic.Int64
	backfills    atomic.Int64
	lastTickTsMs atomic.Int64
	latencyEMA   atomic.Int64
}

func NewOandaProvider(apiToken, accountID, env, restBaseURL, streamBaseURL string, logger *slog.Logger) *OandaProvider {
	cleanEnv := strings.ToLower(strings.TrimSpace(env))
	if cleanEnv != "live" {
		cleanEnv = "practice"
	}
	if strings.TrimSpace(restBaseURL) == "" {
		if cleanEnv == "live" {
			restBaseURL = "https://api-fxtrade.oanda.com"
		} else {
			restBaseURL = "https://api-fxpractice.oanda.com"
		}
	}
	if strings.TrimSpace(streamBaseURL) == "" {
		if cleanEnv == "live" {
			streamBaseURL = "https://stream-fxtrade.oanda.com"
		} else {
			streamBaseURL = "https://stream-fxpractice.oanda.com"
		}
	}

	token := strings.TrimSpace(apiToken)
	acct := strings.TrimSpace(accountID)
	st := StateConnecting
	msg := fmt.Sprintf("initializing OANDA v20 (%s)", cleanEnv)
	if token == "" || acct == "" {
		st = StateNotConfigured
		msg = "OANDA_API_TOKEN / OANDA_ACCOUNT_ID not configured — XAUUSD & NDQ await OANDA v20 credentials"
	}

	return &OandaProvider{
		apiToken:     token,
		accountID:    acct,
		restBaseURL:  strings.TrimRight(strings.TrimSpace(restBaseURL), "/"),
		streamURL:    strings.TrimRight(strings.TrimSpace(streamBaseURL), "/"),
		env:          cleanEnv,
		restClient:   NewPooledHTTPClient(15 * time.Second),
		streamClient: &http.Client{Timeout: 0}, // Persistent HTTP chunked stream; guarded by heartbeat watchdog
		logger:       logger.With("provider", "oanda", "env", cleanEnv),
		reloadCh:     make(chan struct{}, 1),
		status: ProviderStatus{
			Provider:    ProviderOanda,
			State:       st,
			Message:     msg,
			UpdatedAtMs: time.Now().UnixMilli(),
		},
	}
}

func (p *OandaProvider) Name() ProviderName { return ProviderOanda }

func (p *OandaProvider) Status() ProviderStatus {
	p.mu.RLock()
	st := p.status
	p.mu.RUnlock()
	st.ReconnectCount = p.reconnects.Load()
	st.BackfillCount = p.backfills.Load()
	st.LastTickTsMs = p.lastTickTsMs.Load()
	st.AvgLatencyMs = p.latencyEMA.Load()
	return st
}

func (p *OandaProvider) UpdateSymbols(symbols []string) {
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

func (p *OandaProvider) creds() (apiToken, accountID, env, restBaseURL, streamURL string) {
	p.mu.RLock()
	apiToken, accountID, env, restBaseURL, streamURL = p.apiToken, p.accountID, p.env, p.restBaseURL, p.streamURL
	p.mu.RUnlock()
	return
}

// UpdateCredentials hot-reloads OANDA v20 API credentials & environment without restarting the container.
func (p *OandaProvider) UpdateCredentials(apiToken, accountID, env string) {
	cleanEnv := strings.ToLower(strings.TrimSpace(env))
	if cleanEnv != "live" {
		cleanEnv = "practice"
	}
	restURL := "https://api-fxpractice.oanda.com"
	streamURL := "https://stream-fxpractice.oanda.com"
	if cleanEnv == "live" {
		restURL = "https://api-fxtrade.oanda.com"
		streamURL = "https://stream-fxtrade.oanda.com"
	}

	p.mu.Lock()
	p.apiToken = strings.TrimSpace(apiToken)
	p.accountID = strings.TrimSpace(accountID)
	p.env = cleanEnv
	p.restBaseURL = restURL
	p.streamURL = streamURL
	p.mu.Unlock()

	select {
	case p.reloadCh <- struct{}{}:
	default:
	}
}

// TestOandaCredentials validates an OANDA v20 token & account ID against /v3/accounts/{id}/summary.
func TestOandaCredentials(ctx context.Context, apiToken, accountID, env string) error {
	tok := strings.TrimSpace(apiToken)
	acct := strings.TrimSpace(accountID)
	if tok == "" || acct == "" {
		return fmt.Errorf("api_token and account_id are required")
	}
	base := "https://api-fxpractice.oanda.com"
	if strings.ToLower(strings.TrimSpace(env)) == "live" {
		base = "https://api-fxtrade.oanda.com"
	}
	u := fmt.Sprintf("%s/v3/accounts/%s/summary", base, url.PathEscape(acct))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+tok)

	client := NewPooledHTTPClient(10 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("oanda network error: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("oanda rejected credentials (HTTP %d — check token, account ID, and practice/live env)", resp.StatusCode)
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("oanda returned HTTP %d", resp.StatusCode)
	}
	return nil
}

func (p *OandaProvider) Start(ctx context.Context, symbols []string, cb Callbacks) {
	p.UpdateSymbols(symbols)
	go p.runLoop(ctx, cb)
}

func (p *OandaProvider) runLoop(ctx context.Context, cb Callbacks) {
	attempt := 0
	for {
		if ctx.Err() != nil {
			return
		}

		tok, acct, envName, _, _ := p.creds()
		if tok == "" || acct == "" {
			p.setStatus(StateNotConfigured, "OANDA v20 credentials not configured — configure in Admin -> Integrations or via env/SOPS", cb)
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
			p.setStatus(StateStale, "no OANDA instruments subscribed", cb)
			select {
			case <-ctx.Done():
				return
			case <-p.reloadCh:
				continue
			case <-time.After(5 * time.Second):
				continue
			}
		}

		// Backfill M1 historical candles + previous daily close on startup and reconnect
		p.backfillAll(ctx, syms, cb)

		if attempt > 0 {
			p.reconnects.Add(1)
			p.setStatus(StateReconnecting, fmt.Sprintf("reconnecting to OANDA %s (attempt %d)", envName, attempt), cb)
		} else {
			p.setStatus(StateConnecting, fmt.Sprintf("connecting to OANDA v20 (%s)", envName), cb)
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
		p.logger.Warn("oanda pricing stream disconnected, backing off", "err", err, "backoff", wait.String())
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

func (p *OandaProvider) streamOnce(ctx context.Context, symbols []string, cb Callbacks) error {
	apiToken, accountID, envName, _, streamURL := p.creds()
	if apiToken == "" || accountID == "" {
		return errSymbolsReloaded
	}
	instruments := make([]string, 0, len(symbols))
	wireToCanonical := make(map[string]string, len(symbols))
	for _, sym := range symbols {
		inst := toOandaInstrument(sym)
		instruments = append(instruments, inst)
		wireToCanonical[inst] = sym
	}

	endpoint := fmt.Sprintf("%s/v3/accounts/%s/pricing/stream?instruments=%s",
		streamURL, url.PathEscape(accountID), url.QueryEscape(strings.Join(instruments, ",")))

	sessionCtx, sessionCancel := context.WithCancel(ctx)
	defer sessionCancel()

	req, err := http.NewRequestWithContext(sessionCtx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+apiToken)
	req.Header.Set("Accept", "application/json")

	resp, err := p.streamClient.Do(req)
	if err != nil {
		return fmt.Errorf("connect oanda stream: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("oanda stream HTTP %d (check OANDA_API_TOKEN / OANDA_ACCOUNT_ID)", resp.StatusCode)
	}

	p.setStatus(StateLive, fmt.Sprintf("streaming %d instrument(s) via OANDA v20 (%s)", len(symbols), envName), cb)
	p.logger.Info("connected to OANDA v20 pricing stream", "instruments", instruments)

	lastActivityMs := atomic.Int64{}
	lastActivityMs.Store(time.Now().UnixMilli())
	reloadTriggered := atomic.Bool{}

	// OANDA emits HEARTBEAT every 5s; cancel if silent > 25s or symbols changed
	go func() {
		watchdog := time.NewTicker(5 * time.Second)
		defer watchdog.Stop()
		for {
			select {
			case <-sessionCtx.Done():
				return
			case <-p.reloadCh:
				reloadTriggered.Store(true)
				sessionCancel()
				return
			case <-watchdog.C:
				if time.Now().UnixMilli()-lastActivityMs.Load() > 25000 {
					p.setStatus(StateStale, "no OANDA heartbeat in 25s; reconnecting", cb)
					sessionCancel()
					return
				}
			}
		}
	}()

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		lastActivityMs.Store(time.Now().UnixMilli())
		p.handleStreamLine([]byte(line), wireToCanonical, cb)
	}

	if reloadTriggered.Load() {
		return errSymbolsReloaded
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return fmt.Errorf("oanda stream closed by server")
}

type oandaStreamPrice struct {
	Type       string `json:"type"`
	Instrument string `json:"instrument"`
	Time       string `json:"time"`
	Bids       []struct {
		Price     string `json:"price"`
		Liquidity int64  `json:"liquidity"`
	} `json:"bids"`
	Asks []struct {
		Price     string `json:"price"`
		Liquidity int64  `json:"liquidity"`
	} `json:"asks"`
	CloseoutBid string `json:"closeoutBid"`
	CloseoutAsk string `json:"closeoutAsk"`
}

func (p *OandaProvider) handleStreamLine(raw []byte, wireToCanonical map[string]string, cb Callbacks) {
	recvMs := time.Now().UnixMilli()
	var msg oandaStreamPrice
	if err := json.Unmarshal(raw, &msg); err != nil {
		return
	}
	if msg.Type != "PRICE" {
		return
	}

	var bid, ask float64
	if len(msg.Bids) > 0 {
		bid, _ = strconv.ParseFloat(msg.Bids[0].Price, 64)
	} else if msg.CloseoutBid != "" {
		bid, _ = strconv.ParseFloat(msg.CloseoutBid, 64)
	}
	if len(msg.Asks) > 0 {
		ask, _ = strconv.ParseFloat(msg.Asks[0].Price, 64)
	} else if msg.CloseoutAsk != "" {
		ask, _ = strconv.ParseFloat(msg.CloseoutAsk, 64)
	}
	if bid <= 0 && ask <= 0 {
		return
	}

	mid := bid
	if bid > 0 && ask > 0 {
		mid = (bid + ask) / 2.0
	} else if ask > 0 {
		mid = ask
	}

	canonical := wireToCanonical[msg.Instrument]
	if canonical == "" {
		canonical = fromOandaInstrument(msg.Instrument)
	}
	exTsMs := parseRFC3339Ms(msg.Time, recvMs)
	p.recordLatency(exTsMs, recvMs)

	if cb.OnQuote != nil && bid > 0 && ask > 0 {
		cb.OnQuote(QuoteUpdate{
			Symbol:       canonical,
			Bid:          bid,
			Ask:          ask,
			ExchangeTsMs: exTsMs,
			ReceiveTsMs:  recvMs,
			Source:       string(ProviderOanda),
		})
	}
	if cb.OnTrade != nil && mid > 0 {
		cb.OnTrade(TradeTick{
			Symbol:       canonical,
			Price:        mid,
			Size:         1,
			ExchangeTsMs: exTsMs,
			ReceiveTsMs:  recvMs,
			Source:       string(ProviderOanda),
		})
	}
}

func oandaGranularity(tf string) string {
	switch CanonicalTimeframe(tf) {
	case "5m":
		return "M5"
	case "10m":
		return "M10"
	case "15m":
		return "M15"
	case "30m":
		return "M30"
	case "1h":
		return "H1"
	case "4h":
		return "H4"
	case "1d":
		return "D"
	case "1w":
		return "W"
	case "1M":
		return "M"
	default:
		return "M1"
	}
}

func (p *OandaProvider) FetchHistoricalBars(ctx context.Context, symbol, timeframe string, limit int, beforeUnixSec int64) ([]Bar, float64, error) {
	apiToken, _, _, restBaseURL, _ := p.creds()
	if apiToken == "" {
		return nil, 0, nil
	}
	if limit <= 0 || limit > 5000 {
		limit = 500
	}
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	inst := toOandaInstrument(sym)
	gran := oandaGranularity(timeframe)

	u := fmt.Sprintf("%s/v3/instruments/%s/candles?granularity=%s&count=%d&price=M",
		restBaseURL, url.PathEscape(inst), url.QueryEscape(gran), limit)
	if beforeUnixSec > 0 {
		toStr := time.Unix(beforeUnixSec-1, 0).UTC().Format(time.RFC3339)
		u += "&to=" + url.QueryEscape(toStr)
	}

	var prevCloseCh chan float64
	if beforeUnixSec <= 0 && !ShouldSkipPrevClose(ctx) {
		prevCloseCh = make(chan float64, 1)
		go func() {
			prevCloseCh <- p.fetchPrevDailyClose(ctx, inst)
		}()
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+apiToken)
	req.Header.Set("Accept-Datetime-Format", "RFC3339")

	resp, err := p.restClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, 0, fmt.Errorf("oanda candles HTTP %d for %s (%s)", resp.StatusCode, sym, inst)
	}

	var payload struct {
		Candles []struct {
			Complete bool   `json:"complete"`
			Volume   int    `json:"volume"`
			Time     string `json:"time"`
			Mid      *struct {
				O string `json:"o"`
				H string `json:"h"`
				L string `json:"l"`
				C string `json:"c"`
			} `json:"mid"`
		} `json:"candles"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, 0, err
	}

	bars := make([]Bar, 0, len(payload.Candles))
	for _, c := range payload.Candles {
		if c.Mid == nil {
			continue
		}
		ts, err := time.Parse(time.RFC3339Nano, c.Time)
		if err != nil {
			continue
		}
		if beforeUnixSec > 0 && ts.Unix() >= beforeUnixSec {
			continue
		}
		o, errO := strconv.ParseFloat(c.Mid.O, 64)
		h, errH := strconv.ParseFloat(c.Mid.H, 64)
		l, errL := strconv.ParseFloat(c.Mid.L, 64)
		cl, errC := strconv.ParseFloat(c.Mid.C, 64)
		if errO != nil || errH != nil || errL != nil || errC != nil || cl <= 0 {
			continue
		}
		bars = append(bars, Bar{
			Symbol:     sym,
			Time:       ts.Unix(),
			Open:       o,
			High:       h,
			Low:        l,
			Close:      cl,
			Volume:     float64(c.Volume),
			TradeCount: c.Volume,
			Source:     string(ProviderOanda),
		})
	}

	var prevClose float64
	if prevCloseCh != nil {
		prevClose = <-prevCloseCh
	}
	return bars, prevClose, nil
}

func (p *OandaProvider) fetchPrevDailyClose(ctx context.Context, inst string) float64 {
	apiToken, _, _, restBaseURL, _ := p.creds()
	if apiToken == "" {
		return 0
	}
	u := fmt.Sprintf("%s/v3/instruments/%s/candles?granularity=D&count=2&price=M",
		restBaseURL, url.PathEscape(inst))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0
	}
	req.Header.Set("Authorization", "Bearer "+apiToken)
	resp, err := p.restClient.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0
	}
	var payload struct {
		Candles []struct {
			Complete bool `json:"complete"`
			Mid      *struct {
				C string `json:"c"`
			} `json:"mid"`
		} `json:"candles"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil || len(payload.Candles) == 0 {
		return 0
	}
	// Use the most recent completed daily candle as previous close
	for i := len(payload.Candles) - 1; i >= 0; i-- {
		if payload.Candles[i].Complete && payload.Candles[i].Mid != nil {
			v, _ := strconv.ParseFloat(payload.Candles[i].Mid.C, 64)
			if v > 0 {
				return v
			}
		}
	}
	if payload.Candles[0].Mid != nil {
		v, _ := strconv.ParseFloat(payload.Candles[0].Mid.C, 64)
		return v
	}
	return 0
}

func (p *OandaProvider) backfillAll(ctx context.Context, symbols []string, cb Callbacks) {
	runBounded(ctx, 4, symbols, func(sym string) {
		bars, prevClose, err := p.FetchHistoricalBars(ctx, sym, "1m", 500, 0)
		if err != nil {
			p.logger.Warn("oanda historical backfill skipped", "symbol", sym, "err", err)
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

// toOandaInstrument maps canonical watchlist symbols to OANDA v20 instrument names.
func toOandaInstrument(symbol string) string {
	clean := strings.ToUpper(strings.TrimSpace(symbol))
	if strings.Contains(clean, "_") {
		return clean
	}
	switch clean {
	case "NDQ", "NAS100", "NDX":
		return "NAS100_USD"
	case "SPX500", "US500", "SPX":
		return "SPX500_USD"
	case "US30", "DJI":
		return "US30_USD"
	case "WTICOUSD", "WTI":
		return "WTICO_USD"
	case "BCOUSD", "BRENT":
		return "BCO_USD"
	case "USB10YUSD", "US10Y":
		return "USB10Y_USD"
	}
	if len(clean) == 6 {
		return clean[:3] + "_" + clean[3:]
	}
	return clean
}

func fromOandaInstrument(inst string) string {
	clean := strings.ToUpper(strings.TrimSpace(inst))
	if clean == "NAS100_USD" {
		return "NDQ"
	}
	return strings.ReplaceAll(clean, "_", "")
}

func (p *OandaProvider) recordLatency(exTsMs, recvMs int64) {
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

func (p *OandaProvider) getSymbols() []string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	out := make([]string, len(p.symbols))
	copy(out, p.symbols)
	return out
}

func (p *OandaProvider) setStatus(state FeedState, msg string, cb Callbacks) {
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
