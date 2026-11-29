package engine

import (
	"context"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	"market-telemetry-platform/backend-go/internal/feed"
)

const maxRingBars = 1500 // ~25 hours of 1m bars hot in RAM per symbol

type SymbolSnapshot struct {
	Symbol         string            `json:"symbol"`
	DisplayName    string            `json:"display_name"`
	AssetClass     feed.AssetClass   `json:"asset_class"`
	Provider       feed.ProviderName `json:"provider"`
	MarketTimezone string            `json:"market_timezone"`
	SortOrder      int               `json:"sort_order"`
	Notes          string            `json:"notes,omitempty"`
	Session        MarketSession     `json:"session"`
	LastPrice      float64           `json:"last_price"`
	Bid            float64           `json:"bid"`
	Ask            float64           `json:"ask"`
	PrevClose      float64           `json:"prev_close"`
	Change         float64           `json:"change"`
	ChangePct      float64           `json:"change_pct"`
	LastBar        *feed.Bar         `json:"last_bar,omitempty"`
	LastExchangeMs int64             `json:"last_exchange_ms"`
	LastReceiveMs  int64             `json:"last_receive_ms"`
	FeedLatencyMs  int64             `json:"feed_latency_ms"`
	TicksPerSec    float64           `json:"ticks_per_sec"`
}

// StreamEvent is emitted off the hot path to the WebSocket Fan-Out Hub.
type StreamEvent struct {
	Symbol     string
	AssetClass feed.AssetClass
	Quote      SymbolSnapshot
	Bar1m      *feed.Bar
}

type symbolState struct {
	mu             sync.RWMutex
	meta           feed.SymbolMeta
	bars           []feed.Bar // chronological 1m bars ring buffer (RAM-only, not persisted to Postgres)
	lastPrice      float64
	bid            float64
	ask            float64
	prevClose      float64
	lastExchangeMs int64
	lastReceiveMs  int64
	feedLatencyMs  int64
	tickTimestamps []int64 // rolling 5-second tick window for ticks/sec
}

type cachedBarsEntry struct {
	bars      []feed.Bar
	prevClose float64
	fetchedAt time.Time
}

type Engine struct {
	store     *Store
	providers map[feed.ProviderName]feed.Provider
	logger    *slog.Logger

	mu       sync.RWMutex
	symbols  map[string]*symbolState
	statuses map[feed.ProviderName]feed.ProviderStatus

	tfCacheMu sync.RWMutex
	tfCache   map[string]cachedBarsEntry

	inflightMu sync.Mutex
	inflight   map[string]*inflightCall

	onEvent          func(StreamEvent)
	onProviderStatus func(feed.ProviderStatus)
}

func New(store *Store, providers []feed.Provider, logger *slog.Logger) *Engine {
	pm := make(map[feed.ProviderName]feed.Provider, len(providers))
	st := make(map[feed.ProviderName]feed.ProviderStatus, len(providers))
	for _, p := range providers {
		pm[p.Name()] = p
		st[p.Name()] = p.Status()
	}
	return &Engine{
		store:     store,
		providers: pm,
		logger:    logger.With("component", "engine"),
		symbols:   make(map[string]*symbolState),
		statuses:  st,
		tfCache:   make(map[string]cachedBarsEntry),
		inflight:  make(map[string]*inflightCall),
	}
}

func (e *Engine) SetListeners(onEvent func(StreamEvent), onProviderStatus func(feed.ProviderStatus)) {
	e.onEvent = onEvent
	e.onProviderStatus = onProviderStatus
}

func (e *Engine) Start(ctx context.Context) error {
	metas, err := e.store.ListWatchlist(ctx)
	if err != nil {
		return err
	}

	e.mu.Lock()
	for _, m := range metas {
		e.symbols[m.Symbol] = &symbolState{
			meta: m,
		}
	}
	e.mu.Unlock()

	// Start each upstream provider with its assigned symbols (1m bars stay purely in RAM)
	grouped := e.groupSymbolsByProvider()
	cb := feed.Callbacks{
		OnTrade:          e.handleTrade,
		OnQuote:          e.handleQuote,
		OnOfficialBar:    e.handleOfficialBar,
		OnPrevClose:      e.handlePrevClose,
		OnBackfillBars:   func(sym string, bars []feed.Bar) { e.ingestBackfill(sym, bars) },
		OnProviderStatus: e.handleProviderStatus,
	}
	for name, prov := range e.providers {
		prov.Start(ctx, grouped[name], cb)
	}

	// Pre-warm default 1d (plus 1h, 5m) bars in RAM for sub-ms symbol switching
	go e.prewarmWatchlist(ctx)
	return nil
}

func (e *Engine) WatchlistSnapshots(includeUSLive bool) []SymbolSnapshot {
	e.mu.RLock()
	states := make([]*symbolState, 0, len(e.symbols))
	for _, st := range e.symbols {
		states = append(states, st)
	}
	e.mu.RUnlock()

	now := time.Now()
	out := make([]SymbolSnapshot, 0, len(states))
	for _, st := range states {
		snap := st.snapshot(now)
		if !includeUSLive && snap.AssetClass != feed.AssetCrypto {
			// Guest view: hide live US prices/quotes to satisfy non-professional exchange rules
			snap.LastPrice = 0
			snap.Bid = 0
			snap.Ask = 0
			snap.PrevClose = 0
			snap.Change = 0
			snap.ChangePct = 0
			snap.LastBar = nil
			snap.FeedLatencyMs = 0
			snap.TicksPerSec = 0
		}
		out = append(out, snap)
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].SortOrder != out[j].SortOrder {
			return out[i].SortOrder < out[j].SortOrder
		}
		return out[i].Symbol < out[j].Symbol
	})
	return out
}

func (e *Engine) GetSymbolMeta(symbol string) (feed.SymbolMeta, bool) {
	e.mu.RLock()
	st, ok := e.symbols[strings.ToUpper(strings.TrimSpace(symbol))]
	e.mu.RUnlock()
	if !ok {
		return feed.SymbolMeta{}, false
	}
	st.mu.RLock()
	defer st.mu.RUnlock()
	return st.meta, true
}

func (e *Engine) GetBars(ctx context.Context, symbol, timeframe string, limit int) ([]feed.Bar, SymbolSnapshot, bool) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	e.mu.RLock()
	st, ok := e.symbols[sym]
	e.mu.RUnlock()
	if !ok {
		return nil, SymbolSnapshot{}, false
	}

	if limit <= 0 || limit > 1000 {
		limit = 400
	}
	tf := feed.CanonicalTimeframe(timeframe)

	st.mu.RLock()
	provName := st.meta.Provider
	hasPrevClose := st.prevClose > 0
	raw1m := make([]feed.Bar, len(st.bars))
	copy(raw1m, st.bars)
	st.mu.RUnlock()

	// For 1m: serve hot RAM ring buffer (with on-demand provider fetch if empty)
	if tf == "1m" {
		if len(raw1m) == 0 {
			if prov, exists := e.providers[provName]; exists {
				reqCtx := ctx
				if hasPrevClose {
					reqCtx = feed.WithSkipPrevClose(ctx)
				}
				if fetched, prevClose, err := prov.FetchHistoricalBars(reqCtx, sym, "1m", 500, 0); err == nil && len(fetched) > 0 {
					if prevClose > 0 {
						e.handlePrevClose(sym, prevClose)
					}
					e.ingestBackfill(sym, fetched)
					st.mu.RLock()
					raw1m = make([]feed.Bar, len(st.bars))
					copy(raw1m, st.bars)
					st.mu.RUnlock()
				}
			}
		}
		if len(raw1m) > limit {
			raw1m = raw1m[len(raw1m)-limit:]
		}
		return raw1m, st.snapshot(time.Now()), true
	}

	// For higher timeframes (5m..1M): serve from SWR RAM cache (<1ms hit) + stitch live 1m tail!
	bars, prevClose := e.fetchCachedTimeframe(ctx, provName, sym, tf, limit, hasPrevClose)
	if prevClose > 0 {
		e.handlePrevClose(sym, prevClose)
	}
	if len(bars) > 0 && len(raw1m) > 0 {
		bars = stitchLiveTail(bars, raw1m, tf)
	} else if len(bars) == 0 && len(raw1m) > 0 {
		bars = aggregateBars(raw1m, timeframeSeconds(tf))
	}
	if len(bars) > limit {
		bars = bars[len(bars)-limit:]
	}
	return bars, st.snapshot(time.Now()), true
}

// GetBarsBefore paginates older historical bars strictly before beforeUnixSec (with immutable RAM cache + singleflight).
func (e *Engine) GetBarsBefore(ctx context.Context, meta feed.SymbolMeta, timeframe string, beforeUnixSec int64, limit int) ([]feed.Bar, error) {
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	tf := feed.CanonicalTimeframe(timeframe)
	return e.fetchCachedBarsBefore(ctx, meta.Provider, meta.Symbol, tf, beforeUnixSec, limit)
}

// PreviewBars fetches bars and builds a live snapshot for an ad-hoc catalog symbol NOT saved in the watchlist.
func (e *Engine) PreviewBars(ctx context.Context, meta feed.SymbolMeta, timeframe string, limit int) ([]feed.Bar, SymbolSnapshot, error) {
	if limit <= 0 || limit > 1000 {
		limit = 400
	}
	sym := strings.ToUpper(strings.TrimSpace(meta.Symbol))
	tf := feed.CanonicalTimeframe(timeframe)

	bars, prevClose := e.fetchCachedTimeframe(ctx, meta.Provider, sym, tf, limit, false)
	if len(bars) > limit {
		bars = bars[len(bars)-limit:]
	}

	now := time.Now()
	var lastPrice float64
	var lastBar *feed.Bar
	if len(bars) > 0 {
		b := bars[len(bars)-1]
		lastPrice = b.Close
		lastBar = &b
		if prevClose == 0 {
			prevClose = bars[0].Open
		}
	}
	var chg, chgPct float64
	if lastPrice > 0 && prevClose > 0 {
		chg = lastPrice - prevClose
		chgPct = (chg / prevClose) * 100.0
	}

	snap := SymbolSnapshot{
		Symbol:         sym,
		DisplayName:    meta.DisplayName,
		AssetClass:     meta.AssetClass,
		Provider:       meta.Provider,
		MarketTimezone: MarketTimezoneFor(meta.Provider, meta.AssetClass, sym),
		Session:        CurrentSession(meta.AssetClass, now),
		LastPrice:      lastPrice,
		PrevClose:      prevClose,
		Change:         chg,
		ChangePct:      chgPct,
		LastBar:        lastBar,
	}
	return bars, snap, nil
}

func (e *Engine) AddSymbol(ctx context.Context, meta feed.SymbolMeta) (SymbolSnapshot, error) {
	saved, err := e.store.UpsertWatchlistSymbol(ctx, meta)
	if err != nil {
		return SymbolSnapshot{}, err
	}

	e.mu.Lock()
	st, exists := e.symbols[saved.Symbol]
	if !exists {
		st = &symbolState{
			meta: saved,
		}
		e.symbols[saved.Symbol] = st
	} else {
		st.mu.Lock()
		st.meta = saved
		st.mu.Unlock()
	}
	e.mu.Unlock()

	e.syncProviderSubscriptions()
	return st.snapshot(time.Now()), nil
}

func (e *Engine) RemoveSymbol(ctx context.Context, symbol string) error {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if err := e.store.RemoveWatchlistSymbol(ctx, sym); err != nil {
		return err
	}
	e.mu.Lock()
	delete(e.symbols, sym)
	e.mu.Unlock()

	e.syncProviderSubscriptions()
	return nil
}

func (e *Engine) ProviderStatuses() []feed.ProviderStatus {
	e.mu.RLock()
	defer e.mu.RUnlock()
	out := make([]feed.ProviderStatus, 0, len(e.providers))
	for name, prov := range e.providers {
		st := prov.Status()
		if cached, ok := e.statuses[name]; ok && cached.UpdatedAtMs > st.UpdatedAtMs {
			st = cached
		}
		out = append(out, st)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Provider < out[j].Provider })
	return out
}

func (e *Engine) handleTrade(t feed.TradeTick) {
	e.mu.RLock()
	st, ok := e.symbols[t.Symbol]
	e.mu.RUnlock()
	if !ok {
		return
	}

	// Align bar timestamp strictly to exchange timestamp minute boundary (UTC)
	exSec := t.ExchangeTsMs / 1000
	if exSec <= 0 {
		exSec = t.ReceiveTsMs / 1000
	}
	barTime := (exSec / 60) * 60

	st.mu.Lock()
	st.lastPrice = t.Price
	st.lastExchangeMs = t.ExchangeTsMs
	st.lastReceiveMs = t.ReceiveTsMs
	if t.ExchangeTsMs > 0 && t.ReceiveTsMs >= t.ExchangeTsMs {
		lat := t.ReceiveTsMs - t.ExchangeTsMs
		if lat < 60000 {
			st.feedLatencyMs = lat
		}
	}

	// Track rolling 5-second ticks/sec
	cutoff := t.ReceiveTsMs - 5000
	st.tickTimestamps = append(st.tickTimestamps, t.ReceiveTsMs)
	trim := 0
	for trim < len(st.tickTimestamps) && st.tickTimestamps[trim] < cutoff {
		trim++
	}
	if trim > 0 {
		st.tickTimestamps = st.tickTimestamps[trim:]
	}

	// Update or append 1m candle
	var updatedBar feed.Bar
	n := len(st.bars)
	if n > 0 && st.bars[n-1].Time == barTime {
		b := &st.bars[n-1]
		if t.Price > b.High {
			b.High = t.Price
		}
		if t.Price < b.Low {
			b.Low = t.Price
		}
		b.Close = t.Price
		b.Volume += t.Size
		b.TradeCount++
		b.Source = t.Source
		updatedBar = *b
	} else if n == 0 || barTime > st.bars[n-1].Time {
		updatedBar = feed.Bar{
			Symbol:     t.Symbol,
			Time:       barTime,
			Open:       t.Price,
			High:       t.Price,
			Low:        t.Price,
			Close:      t.Price,
			Volume:     t.Size,
			TradeCount: 1,
			Source:     t.Source,
		}
		st.bars = append(st.bars, updatedBar)
		if len(st.bars) > maxRingBars {
			st.bars = st.bars[len(st.bars)-maxRingBars:]
		}
	} else {
		// Out-of-order late tick for an older bar in ring buffer: merge cleanly without moving tail
		for i := n - 1; i >= 0 && i >= n-5; i-- {
			if st.bars[i].Time == barTime {
				if t.Price > st.bars[i].High {
					st.bars[i].High = t.Price
				}
				if t.Price < st.bars[i].Low {
					st.bars[i].Low = t.Price
				}
				st.bars[i].Volume += t.Size
				st.bars[i].TradeCount++
				updatedBar = st.bars[i]
				break
			}
		}
	}

	assetClass := st.meta.AssetClass
	snap := st.snapshotLocked(time.Now())
	st.mu.Unlock()

	if e.onEvent != nil {
		var barPtr *feed.Bar
		if updatedBar.Time > 0 {
			barCopy := updatedBar
			barPtr = &barCopy
		}
		e.onEvent(StreamEvent{
			Symbol:     t.Symbol,
			AssetClass: assetClass,
			Quote:      snap,
			Bar1m:      barPtr,
		})
	}
}

func (e *Engine) handleQuote(q QuoteUpdate) {
	e.mu.RLock()
	st, ok := e.symbols[q.Symbol]
	e.mu.RUnlock()
	if !ok {
		return
	}

	st.mu.Lock()
	if q.Bid > 0 {
		st.bid = q.Bid
	}
	if q.Ask > 0 {
		st.ask = q.Ask
	}
	if st.lastPrice == 0 && q.Bid > 0 && q.Ask > 0 {
		st.lastPrice = (q.Bid + q.Ask) / 2
	}
	st.lastReceiveMs = q.ReceiveTsMs
	assetClass := st.meta.AssetClass
	snap := st.snapshotLocked(time.Now())
	st.mu.Unlock()

	if e.onEvent != nil {
		e.onEvent(StreamEvent{
			Symbol:     q.Symbol,
			AssetClass: assetClass,
			Quote:      snap,
		})
	}
}

func (e *Engine) handleOfficialBar(b feed.Bar) {
	e.mu.RLock()
	st, ok := e.symbols[b.Symbol]
	e.mu.RUnlock()
	if !ok {
		return
	}

	st.mu.Lock()
	mergeBarLocked(st, b)
	st.lastPrice = b.Close
	st.lastReceiveMs = time.Now().UnixMilli()
	assetClass := st.meta.AssetClass
	snap := st.snapshotLocked(time.Now())
	st.mu.Unlock()

	if e.onEvent != nil {
		barCopy := b
		e.onEvent(StreamEvent{
			Symbol:     b.Symbol,
			AssetClass: assetClass,
			Quote:      snap,
			Bar1m:      &barCopy,
		})
	}
}

func (e *Engine) handlePrevClose(symbol string, prevClose float64) {
	e.mu.RLock()
	st, ok := e.symbols[symbol]
	e.mu.RUnlock()
	if !ok || prevClose <= 0 {
		return
	}
	st.mu.Lock()
	st.prevClose = prevClose
	st.mu.Unlock()
}

func (e *Engine) seedLastPriceIfEmpty(symbol string, price float64) {
	e.mu.RLock()
	st, ok := e.symbols[symbol]
	e.mu.RUnlock()
	if !ok || price <= 0 {
		return
	}
	st.mu.Lock()
	if st.lastPrice == 0 {
		st.lastPrice = price
	}
	st.mu.Unlock()
}

func (e *Engine) ingestBackfill(symbol string, bars []feed.Bar) {
	e.mu.RLock()
	st, ok := e.symbols[symbol]
	e.mu.RUnlock()
	if !ok || len(bars) == 0 {
		return
	}

	st.mu.Lock()
	for _, b := range bars {
		mergeBarLocked(st, b)
	}
	if len(st.bars) > maxRingBars {
		st.bars = st.bars[len(st.bars)-maxRingBars:]
	}
	if st.lastPrice == 0 && len(st.bars) > 0 {
		st.lastPrice = st.bars[len(st.bars)-1].Close
	}
	if st.prevClose == 0 && len(st.bars) > 0 {
		st.prevClose = st.bars[0].Open
	}
	st.mu.Unlock()
}

func (e *Engine) handleProviderStatus(st feed.ProviderStatus) {
	e.mu.Lock()
	e.statuses[st.Provider] = st
	e.mu.Unlock()
	if e.onProviderStatus != nil {
		e.onProviderStatus(st)
	}
}

func (e *Engine) groupSymbolsByProvider() map[feed.ProviderName][]string {
	e.mu.RLock()
	defer e.mu.RUnlock()
	grouped := make(map[feed.ProviderName][]string)
	for _, st := range e.symbols {
		st.mu.RLock()
		if st.meta.Enabled {
			grouped[st.meta.Provider] = append(grouped[st.meta.Provider], st.meta.Symbol)
		}
		st.mu.RUnlock()
	}
	for k := range grouped {
		sort.Strings(grouped[k])
	}
	return grouped
}

func (e *Engine) syncProviderSubscriptions() {
	grouped := e.groupSymbolsByProvider()
	for name, prov := range e.providers {
		prov.UpdateSymbols(grouped[name])
	}
}

func (s *symbolState) snapshot(now time.Time) SymbolSnapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.snapshotLocked(now)
}

func (s *symbolState) snapshotLocked(now time.Time) SymbolSnapshot {
	var lastBar *feed.Bar
	if len(s.bars) > 0 {
		b := s.bars[len(s.bars)-1]
		lastBar = &b
	}

	var chg, chgPct float64
	if s.lastPrice > 0 && s.prevClose > 0 {
		chg = s.lastPrice - s.prevClose
		chgPct = (chg / s.prevClose) * 100.0
	}

	cutoff := now.UnixMilli() - 5000
	recentTicks := 0
	for i := len(s.tickTimestamps) - 1; i >= 0; i-- {
		if s.tickTimestamps[i] >= cutoff {
			recentTicks++
		} else {
			break
		}
	}

	return SymbolSnapshot{
		Symbol:         s.meta.Symbol,
		DisplayName:    s.meta.DisplayName,
		AssetClass:     s.meta.AssetClass,
		Provider:       s.meta.Provider,
		MarketTimezone: MarketTimezoneFor(s.meta.Provider, s.meta.AssetClass, s.meta.Symbol),
		SortOrder:      s.meta.SortOrder,
		Notes:          s.meta.Notes,
		Session:        CurrentSession(s.meta.AssetClass, now),
		LastPrice:      s.lastPrice,
		Bid:            s.bid,
		Ask:            s.ask,
		PrevClose:      s.prevClose,
		Change:         chg,
		ChangePct:      chgPct,
		LastBar:        lastBar,
		LastExchangeMs: s.lastExchangeMs,
		LastReceiveMs:  s.lastReceiveMs,
		FeedLatencyMs:  s.feedLatencyMs,
		TicksPerSec:    float64(recentTicks) / 5.0,
	}
}

func mergeBarLocked(st *symbolState, b feed.Bar) {
	if b.Time <= 0 || b.Close <= 0 {
		return
	}
	idx := sort.Search(len(st.bars), func(i int) bool { return st.bars[i].Time >= b.Time })
	if idx < len(st.bars) && st.bars[idx].Time == b.Time {
		existing := &st.bars[idx]
		if b.High > existing.High {
			existing.High = b.High
		}
		if b.Low < existing.Low || existing.Low == 0 {
			existing.Low = b.Low
		}
		existing.Close = b.Close
		if b.Volume > existing.Volume {
			existing.Volume = b.Volume
		}
		if b.TradeCount > existing.TradeCount {
			existing.TradeCount = b.TradeCount
		}
		return
	}

	st.bars = append(st.bars, feed.Bar{})
	copy(st.bars[idx+1:], st.bars[idx:])
	st.bars[idx] = b
}

func timeframeSeconds(tf string) int64 {
	switch feed.CanonicalTimeframe(tf) {
	case "5m":
		return 300
	case "10m":
		return 600
	case "15m":
		return 900
	case "30m":
		return 1800
	case "1h":
		return 3600
	case "4h":
		return 14400
	case "1d":
		return 86400
	case "1w":
		return 7 * 86400
	case "1M":
		return 30 * 86400
	default:
		return 60
	}
}

func aggregateBars(bars1m []feed.Bar, bucketSec int64) []feed.Bar {
	if bucketSec <= 60 || len(bars1m) == 0 {
		return bars1m
	}
	out := make([]feed.Bar, 0, len(bars1m)/int(bucketSec/60)+1)
	for _, b := range bars1m {
		bucket := (b.Time / bucketSec) * bucketSec
		if len(out) == 0 || out[len(out)-1].Time != bucket {
			out = append(out, feed.Bar{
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

// Type alias for QuoteUpdate in engine package
type QuoteUpdate = feed.QuoteUpdate
