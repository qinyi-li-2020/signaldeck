package engine

import (
	"context"
	"fmt"
	"sync"
	"time"

	"market-telemetry-platform/backend-go/internal/feed"
)

type inflightCall struct {
	done      chan struct{}
	bars      []feed.Bar
	prevClose float64
}

func cacheTTLsForTimeframe(tf string) (freshTTL, staleTTL time.Duration) {
	switch feed.CanonicalTimeframe(tf) {
	case "1m":
		return 15 * time.Second, 2 * time.Minute
	case "5m", "10m", "15m":
		return 2 * time.Minute, 20 * time.Minute
	case "30m", "1h":
		return 5 * time.Minute, 45 * time.Minute
	case "4h":
		return 15 * time.Minute, 2 * time.Hour
	case "1d", "1w", "1M":
		return 30 * time.Minute, 6 * time.Hour
	default:
		return 60 * time.Second, 10 * time.Minute
	}
}

// fetchCachedTimeframe serves bars with Stale-While-Revalidate (SWR) and singleflight deduplication.
// Callers passing skipPrevClose=true avoid a redundant second upstream HTTP round-trip when prevClose is already known.
func (e *Engine) fetchCachedTimeframe(
	ctx context.Context,
	provName feed.ProviderName,
	sym, tf string,
	limit int,
	skipPrevClose bool,
) ([]feed.Bar, float64) {
	if _, exists := e.providers[provName]; !exists {
		return nil, 0
	}
	key := fmt.Sprintf("%s|%s|%s", provName, sym, tf)
	freshTTL, staleTTL := cacheTTLsForTimeframe(tf)

	e.tfCacheMu.RLock()
	cached, ok := e.tfCache[key]
	e.tfCacheMu.RUnlock()

	if ok && len(cached.bars) > 0 {
		age := time.Since(cached.fetchedAt)
		if age < freshTTL {
			return cloneBars(cached.bars), cached.prevClose
		}
		if age < staleTTL {
			// Stale-While-Revalidate: return hot cached bars in <1ms and refresh asynchronously
			go func() {
				bgCtx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
				defer cancel()
				_, _ = e.fetchSingleflight(bgCtx, key, provName, sym, tf, max(limit, 400), skipPrevClose)
			}()
			return cloneBars(cached.bars), cached.prevClose
		}
	}

	bars, prevClose := e.fetchSingleflight(ctx, key, provName, sym, tf, max(limit, 400), skipPrevClose)
	return cloneBars(bars), prevClose
}

func (e *Engine) fetchSingleflight(
	ctx context.Context,
	key string,
	provName feed.ProviderName,
	sym, tf string,
	limit int,
	skipPrevClose bool,
) ([]feed.Bar, float64) {
	e.inflightMu.Lock()
	if call, running := e.inflight[key]; running {
		e.inflightMu.Unlock()
		select {
		case <-call.done:
			return call.bars, call.prevClose
		case <-ctx.Done():
			return nil, 0
		}
	}
	call := &inflightCall{done: make(chan struct{})}
	e.inflight[key] = call
	e.inflightMu.Unlock()

	defer func() {
		e.inflightMu.Lock()
		delete(e.inflight, key)
		e.inflightMu.Unlock()
		close(call.done)
	}()

	prov, exists := e.providers[provName]
	if !exists {
		return nil, 0
	}

	reqCtx := ctx
	if skipPrevClose {
		reqCtx = feed.WithSkipPrevClose(ctx)
	}
	bars, prevClose, err := prov.FetchHistoricalBars(reqCtx, sym, tf, limit, 0)
	if err != nil {
		e.logger.Warn("historical timeframe fetch failed", "provider", provName, "symbol", sym, "tf", tf, "err", err)
		// If upstream transiently fails, fall back to any older cached entry if present
		e.tfCacheMu.RLock()
		fallback, ok := e.tfCache[key]
		e.tfCacheMu.RUnlock()
		if ok && len(fallback.bars) > 0 {
			call.bars = fallback.bars
			call.prevClose = fallback.prevClose
			return fallback.bars, fallback.prevClose
		}
		return nil, 0
	}

	call.bars = bars
	call.prevClose = prevClose

	if len(bars) > 0 {
		e.tfCacheMu.Lock()
		if len(e.tfCache) > 512 {
			now := time.Now()
			for k, v := range e.tfCache {
				if now.Sub(v.fetchedAt) > 30*time.Minute {
					delete(e.tfCache, k)
				}
			}
		}
		e.tfCache[key] = cachedBarsEntry{
			bars:      bars,
			prevClose: prevClose,
			fetchedAt: time.Now(),
		}
		e.tfCacheMu.Unlock()
	}

	return bars, prevClose
}

// stitchLiveTail folds recent live 1m bars from RAM onto the tail of a cached higher-timeframe slice
// so cached 5m/1h/1d charts reflect real-time prices without waiting on upstream REST polling.
func stitchLiveTail(bars []feed.Bar, raw1m []feed.Bar, tf string) []feed.Bar {
	if len(bars) == 0 || len(raw1m) == 0 {
		return bars
	}
	lastCachedBucket := bars[len(bars)-1].Time
	out := bars

	for _, b1m := range raw1m {
		if b1m.Time < lastCachedBucket || b1m.Close <= 0 {
			continue
		}
		bucket := bucketStartFor(b1m.Time, tf)
		if bucket < lastCachedBucket {
			continue
		}
		tail := &out[len(out)-1]
		if bucket == tail.Time {
			if b1m.High > tail.High {
				tail.High = b1m.High
			}
			if b1m.Low < tail.Low || tail.Low == 0 {
				tail.Low = b1m.Low
			}
			tail.Close = b1m.Close
		} else if bucket > tail.Time {
			out = append(out, feed.Bar{
				Symbol:     b1m.Symbol,
				Time:       bucket,
				Open:       b1m.Open,
				High:       b1m.High,
				Low:        b1m.Low,
				Close:      b1m.Close,
				Volume:     b1m.Volume,
				TradeCount: b1m.TradeCount,
				Source:     b1m.Source,
			})
			lastCachedBucket = bucket
		}
	}
	return out
}

func bucketStartFor(unixSec int64, tf string) int64 {
	switch feed.CanonicalTimeframe(tf) {
	case "5m":
		return (unixSec / 300) * 300
	case "10m":
		return (unixSec / 600) * 600
	case "15m":
		return (unixSec / 900) * 900
	case "30m":
		return (unixSec / 1800) * 1800
	case "1h":
		return (unixSec / 3600) * 3600
	case "4h":
		return (unixSec / 14400) * 14400
	case "1d":
		return (unixSec / 86400) * 86400
	case "1w":
		t := time.Unix(unixSec, 0).UTC()
		diff := (int(t.Weekday()) + 6) % 7
		monday := time.Date(t.Year(), t.Month(), t.Day()-diff, 0, 0, 0, 0, time.UTC)
		return monday.Unix()
	case "1M":
		t := time.Unix(unixSec, 0).UTC()
		first := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
		return first.Unix()
	default:
		return (unixSec / 60) * 60
	}
}

// prewarmWatchlist gently populates the server RAM SWR cache (default 1d first, then 1h and 5m)
// shortly after startup so symbol/timeframe switches resolve in <1ms on the VPS.
func (e *Engine) prewarmWatchlist(ctx context.Context) {
	select {
	case <-ctx.Done():
		return
	case <-time.After(1 * time.Second):
	}

	e.mu.RLock()
	type job struct {
		sym     string
		prov    feed.ProviderName
		hasPrev bool
	}
	jobs := make([]job, 0, len(e.symbols))
	for _, st := range e.symbols {
		st.mu.RLock()
		if st.meta.Enabled && st.meta.Provider != feed.ProviderUnassigned {
			jobs = append(jobs, job{
				sym:     st.meta.Symbol,
				prov:    st.meta.Provider,
				hasPrev: st.prevClose > 0,
			})
		}
		st.mu.RUnlock()
	}
	e.mu.RUnlock()

	if len(jobs) == 0 {
		return
	}

	type tfJob struct {
		job
		tf string
	}
	tfs := []string{"1d", "1h", "5m"}
	workCh := make(chan tfJob, len(jobs)*len(tfs))
	for _, tf := range tfs {
		for _, j := range jobs {
			workCh <- tfJob{job: j, tf: tf}
		}
	}
	close(workCh)

	var wg sync.WaitGroup
	workers := 4
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		go func() {
			defer wg.Done()
			for w := range workCh {
				if ctx.Err() != nil {
					return
				}
				reqCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
				bars, prevClose := e.fetchCachedTimeframe(reqCtx, w.prov, w.sym, w.tf, 400, w.hasPrev)
				if prevClose > 0 {
					e.handlePrevClose(w.sym, prevClose)
				}
				if w.tf == "1d" && len(bars) > 0 {
					e.seedLastPriceIfEmpty(w.sym, bars[len(bars)-1].Close)
				}
				cancel()
			}
		}()
	}
	wg.Wait()
	e.logger.Info("pre-warmed multi-timeframe watchlist cache", "symbols", len(jobs), "timeframes", tfs)
}

func cloneBars(in []feed.Bar) []feed.Bar {
	if len(in) == 0 {
		return nil
	}
	out := make([]feed.Bar, len(in))
	copy(out, in)
	return out
}

// fetchCachedBarsBefore caches immutable historical scroll-back chunks in RAM with singleflight deduplication
// so panning back into older history across symbols is fast and avoids redundant upstream REST calls.
func (e *Engine) fetchCachedBarsBefore(
	ctx context.Context,
	provName feed.ProviderName,
	sym, tf string,
	beforeUnixSec int64,
	limit int,
) ([]feed.Bar, error) {
	prov, exists := e.providers[provName]
	if !exists {
		return nil, nil
	}
	key := fmt.Sprintf("hist|%s|%s|%s|%d|%d", provName, sym, tf, beforeUnixSec, limit)

	e.tfCacheMu.RLock()
	cached, ok := e.tfCache[key]
	e.tfCacheMu.RUnlock()
	if ok && time.Since(cached.fetchedAt) < 2*time.Hour {
		return cloneBars(cached.bars), nil
	}

	e.inflightMu.Lock()
	if call, running := e.inflight[key]; running {
		e.inflightMu.Unlock()
		select {
		case <-call.done:
			return cloneBars(call.bars), nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	call := &inflightCall{done: make(chan struct{})}
	e.inflight[key] = call
	e.inflightMu.Unlock()

	defer func() {
		e.inflightMu.Lock()
		delete(e.inflight, key)
		e.inflightMu.Unlock()
		close(call.done)
	}()

	bars, _, err := prov.FetchHistoricalBars(feed.WithSkipPrevClose(ctx), sym, tf, limit, beforeUnixSec)
	if err != nil {
		return nil, err
	}
	call.bars = bars

	e.tfCacheMu.Lock()
	if len(e.tfCache) > 768 {
		now := time.Now()
		for k, v := range e.tfCache {
			if now.Sub(v.fetchedAt) > 30*time.Minute {
				delete(e.tfCache, k)
			}
		}
	}
	e.tfCache[key] = cachedBarsEntry{
		bars:      bars,
		fetchedAt: time.Now(),
	}
	e.tfCacheMu.Unlock()

	return cloneBars(bars), nil
}

// SparklineData holds a compact downsampled 7-day close-price series for watchlist mini-visualizers.
type SparklineData struct {
	Points      []float64 `json:"points"`
	ChangePct7d float64   `json:"change_pct_7d"`
}

// WatchlistSparklines returns 7-day sparklines for all enabled watchlist symbols in one batch,
// reading directly from the hot RAM SWR cache (falling back to bounded concurrent fetches on cold start).
func (e *Engine) WatchlistSparklines(ctx context.Context, includeUSLive bool) map[string]SparklineData {
	e.mu.RLock()
	type job struct {
		sym       string
		prov      feed.ProviderName
		hasPrev   bool
		lastPrice float64
	}
	jobs := make([]job, 0, len(e.symbols))
	for _, st := range e.symbols {
		st.mu.RLock()
		if st.meta.Enabled && st.meta.Provider != feed.ProviderUnassigned {
			if includeUSLive || st.meta.AssetClass == feed.AssetCrypto {
				jobs = append(jobs, job{
					sym:       st.meta.Symbol,
					prov:      st.meta.Provider,
					hasPrev:   st.prevClose > 0,
					lastPrice: st.lastPrice,
				})
			}
		}
		st.mu.RUnlock()
	}
	e.mu.RUnlock()

	result := make(map[string]SparklineData, len(jobs))
	if len(jobs) == 0 {
		return result
	}

	var (
		mu     sync.Mutex
		wg     sync.WaitGroup
		workCh = make(chan job, len(jobs))
	)
	for _, j := range jobs {
		workCh <- j
	}
	close(workCh)

	workers := 4
	if len(jobs) < workers {
		workers = len(jobs)
	}
	cutoffSec := time.Now().Add(-7 * 24 * time.Hour).Unix()

	wg.Add(workers)
	for i := 0; i < workers; i++ {
		go func() {
			defer wg.Done()
			for j := range workCh {
				if ctx.Err() != nil {
					return
				}
				reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
				// Prefer 1h bars (already pre-warmed in RAM) for crisp 7-day intraday contour
				bars, prevClose := e.fetchCachedTimeframe(reqCtx, j.prov, j.sym, "1h", 200, j.hasPrev)
				if prevClose > 0 {
					e.handlePrevClose(j.sym, prevClose)
				}
				pts := extract7dCloses(bars, cutoffSec, j.lastPrice, 36)
				if len(pts) < 2 {
					// Fallback to 1d bars (also pre-warmed in RAM) if 1h window is sparse
					daily, _ := e.fetchCachedTimeframe(reqCtx, j.prov, j.sym, "1d", 30, true)
					pts = extract7dCloses(daily, cutoffSec-2*86400, j.lastPrice, 16)
				}
				cancel()

				if len(pts) >= 2 && pts[0] > 0 {
					chgPct := ((pts[len(pts)-1] - pts[0]) / pts[0]) * 100.0
					mu.Lock()
					result[j.sym] = SparklineData{
						Points:      pts,
						ChangePct7d: chgPct,
					}
					mu.Unlock()
				}
			}
		}()
	}
	wg.Wait()
	return result
}

func extract7dCloses(bars []feed.Bar, cutoffSec int64, livePrice float64, maxPoints int) []float64 {
	if len(bars) == 0 {
		return nil
	}
	raw := make([]float64, 0, len(bars)+1)
	for _, b := range bars {
		if b.Time >= cutoffSec && b.Close > 0 {
			raw = append(raw, b.Close)
		}
	}
	// If market was closed (e.g. holiday stretch) and fewer than 2 bars fell inside exact 7d, take last 7 bars
	if len(raw) < 2 {
		start := len(bars) - 7
		if start < 0 {
			start = 0
		}
		raw = raw[:0]
		for _, b := range bars[start:] {
			if b.Close > 0 {
				raw = append(raw, b.Close)
			}
		}
	}
	if len(raw) == 0 {
		return nil
	}
	if livePrice > 0 {
		raw[len(raw)-1] = livePrice
	}
	return downsampleSeries(raw, maxPoints)
}

func downsampleSeries(in []float64, maxPoints int) []float64 {
	n := len(in)
	if n <= maxPoints || maxPoints < 2 {
		out := make([]float64, n)
		copy(out, in)
		return out
	}
	out := make([]float64, maxPoints)
	step := float64(n-1) / float64(maxPoints-1)
	for i := 0; i < maxPoints; i++ {
		idx := int(float64(i)*step + 0.5)
		if idx >= n {
			idx = n - 1
		}
		out[i] = in[idx]
	}
	out[0] = in[0]
	out[maxPoints-1] = in[n-1]
	return out
}
