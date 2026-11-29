package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"market-telemetry-platform/backend-go/internal/catalog"
	"market-telemetry-platform/backend-go/internal/engine"
	"market-telemetry-platform/backend-go/internal/feed"
	"market-telemetry-platform/backend-go/internal/ws"
)

type MarketHandlers struct {
	api *API
	eng *engine.Engine
	hub *ws.Hub
	cat *catalog.Service
}

func NewMarketHandlers(api *API, eng *engine.Engine, hub *ws.Hub, cat *catalog.Service) *MarketHandlers {
	return &MarketHandlers{api: api, eng: eng, hub: hub, cat: cat}
}

func (m *MarketHandlers) HandleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "ok",
		"server_ts_ms": time.Now().UnixMilli(),
	})
}

func (m *MarketHandlers) HandleGetWatchlist(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	canLiveUS := m.api.authClient.CanAccessLiveUSMarkets(u)
	writeJSON(w, http.StatusOK, map[string]any{
		"symbols":      m.eng.WatchlistSnapshots(canLiveUS),
		"can_live_us":  canLiveUS,
		"providers":    m.eng.ProviderStatuses(),
		"server_ts_ms": time.Now().UnixMilli(),
	})
}

func (m *MarketHandlers) HandleGetWatchlistSparklines(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	canLiveUS := m.api.authClient.CanAccessLiveUSMarkets(u)
	sparklines := m.eng.WatchlistSparklines(r.Context(), canLiveUS)
	writeJSON(w, http.StatusOK, map[string]any{
		"sparklines":   sparklines,
		"server_ts_ms": time.Now().UnixMilli(),
	})
}

func (m *MarketHandlers) HandleAddWatchlistSymbol(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Symbol      string `json:"symbol"`
		DisplayName string `json:"display_name"`
		AssetClass  string `json:"asset_class"`
		Provider    string `json:"provider"`
		Notes       string `json:"notes"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	sym := strings.ToUpper(strings.TrimSpace(body.Symbol))
	if sym == "" || len(sym) > 20 {
		writeError(w, http.StatusBadRequest, "symbol must be 1-20 characters")
		return
	}

	ac := feed.AssetClass(strings.ToLower(strings.TrimSpace(body.AssetClass)))
	if ac != feed.AssetCrypto && ac != feed.AssetEquity && ac != feed.AssetETF && ac != feed.AssetCommodity {
		if strings.HasSuffix(sym, "USDT") || strings.HasSuffix(sym, "USDC") {
			ac = feed.AssetCrypto
		} else {
			ac = feed.AssetEquity
		}
	}

	prov := feed.ProviderName(strings.ToLower(strings.TrimSpace(body.Provider)))
	if prov != feed.ProviderBinance && prov != feed.ProviderAlpaca && prov != feed.ProviderOanda && prov != feed.ProviderUnassigned {
		switch ac {
		case feed.AssetCrypto:
			prov = feed.ProviderBinance
		case feed.AssetCommodity:
			prov = feed.ProviderOanda
		default:
			prov = feed.ProviderAlpaca
		}
	}

	snap, err := m.eng.AddSymbol(r.Context(), feed.SymbolMeta{
		Symbol:      sym,
		DisplayName: strings.TrimSpace(body.DisplayName),
		AssetClass:  ac,
		Provider:    prov,
		Notes:       strings.TrimSpace(body.Notes),
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	u := CurrentUser(r.Context())
	m.api.authClient.RecordAudit(r.Context(), "watchlist_add", &u.ID, u.Username, m.api.ClientIP(r), map[string]any{
		"symbol": sym, "asset_class": ac, "provider": prov,
	})
	writeJSON(w, http.StatusCreated, map[string]any{"symbol": snap})
}

func (m *MarketHandlers) HandleRemoveWatchlistSymbol(w http.ResponseWriter, r *http.Request) {
	sym := strings.ToUpper(strings.TrimSpace(chi.URLParam(r, "symbol")))
	if err := m.eng.RemoveSymbol(r.Context(), sym); err != nil {
		writeError(w, http.StatusNotFound, "symbol not found")
		return
	}
	u := CurrentUser(r.Context())
	m.api.authClient.RecordAudit(r.Context(), "watchlist_remove", &u.ID, u.Username, m.api.ClientIP(r), map[string]any{"symbol": sym})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (m *MarketHandlers) HandleCatalogSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	ac := r.URL.Query().Get("asset_class")
	prov := r.URL.Query().Get("provider")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	items := m.cat.Search(r.Context(), q, ac, prov, limit)
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
	})
}

func (m *MarketHandlers) HandleGetBars(w http.ResponseWriter, r *http.Request) {
	sym := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("symbol")))
	tf := feed.CanonicalTimeframe(strings.TrimSpace(r.URL.Query().Get("tf")))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 400
	}
	beforeSec, _ := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("before")), 10, 64)

	u := CurrentUser(r.Context())
	meta, inWatchlist := m.eng.GetSymbolMeta(sym)

	if !inWatchlist {
		// Ad-hoc temporary preview mode without adding to watchlist
		prov := feed.ProviderName(strings.ToLower(strings.TrimSpace(r.URL.Query().Get("provider"))))
		ac := feed.AssetClass(strings.ToLower(strings.TrimSpace(r.URL.Query().Get("asset_class"))))
		displayName := strings.TrimSpace(r.URL.Query().Get("display_name"))
		if prov != feed.ProviderBinance && prov != feed.ProviderAlpaca && prov != feed.ProviderOanda {
			if strings.HasSuffix(sym, "USDT") || strings.HasSuffix(sym, "USDC") {
				prov = feed.ProviderBinance
				ac = feed.AssetCrypto
			} else {
				prov = feed.ProviderAlpaca
				if ac == "" {
					ac = feed.AssetEquity
				}
			}
		}
		if ac != feed.AssetCrypto && ac != feed.AssetEquity && ac != feed.AssetETF && ac != feed.AssetCommodity {
			if prov == feed.ProviderBinance {
				ac = feed.AssetCrypto
			} else if prov == feed.ProviderOanda {
				ac = feed.AssetCommodity
			} else {
				ac = feed.AssetEquity
			}
		}
		if displayName == "" {
			displayName = sym
		}
		meta = feed.SymbolMeta{
			Symbol:      sym,
			DisplayName: displayName,
			AssetClass:  ac,
			Provider:    prov,
		}
	}

	if meta.AssetClass != feed.AssetCrypto && !m.api.authClient.CanAccessLiveUSMarkets(u) {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error":           "auth_required",
			"message":         "Sign in with markets:live_stream permission to view US equities, ETFs & FX/metals",
			"require_mfa":     m.api.authClient.RequireMFAForMarkets(),
			"symbol":          sym,
			"asset_class":     meta.AssetClass,
			"display_name":    meta.DisplayName,
			"provider":        meta.Provider,
			"market_timezone": engine.MarketTimezoneFor(meta.Provider, meta.AssetClass, sym),
			"in_watchlist":    inWatchlist,
			"notes":           meta.Notes,
			"bars":            []feed.Bar{},
		})
		return
	}

	// Paginated older history request (dynamic scroll-back)
	if beforeSec > 0 {
		older, err := m.eng.GetBarsBefore(r.Context(), meta, tf, beforeSec, limit)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"symbol":       sym,
				"timeframe":    tf,
				"in_watchlist": inWatchlist,
				"bars":         []feed.Bar{},
				"has_more":     false,
				"server_ts_ms": time.Now().UnixMilli(),
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"symbol":       sym,
			"timeframe":    tf,
			"in_watchlist": inWatchlist,
			"bars":         older,
			"has_more":     len(older) > 0,
			"server_ts_ms": time.Now().UnixMilli(),
		})
		return
	}

	var (
		bars []feed.Bar
		snap engine.SymbolSnapshot
	)
	if inWatchlist {
		bars, snap, _ = m.eng.GetBars(r.Context(), sym, tf, limit)
	} else {
		bars, snap, _ = m.eng.PreviewBars(r.Context(), meta, tf, limit)
	}

	// Weak ETag avoids re-sending 400 JSON candles when background revalidation sees unchanged bars
	etag := buildBarsETag(sym, tf, bars, snap.LastPrice)
	w.Header().Set("ETag", etag)
	if inm := strings.TrimSpace(r.Header.Get("If-None-Match")); inm != "" && inm == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"symbol":       sym,
		"timeframe":    tf,
		"in_watchlist": inWatchlist,
		"snapshot":     snap,
		"bars":         bars,
		"has_more":     len(bars) > 0,
		"server_ts_ms": time.Now().UnixMilli(),
	})
}

func buildBarsETag(sym, tf string, bars []feed.Bar, lastPrice float64) string {
	var firstTs, lastTs int64
	var lastClose, lastVol float64
	if len(bars) > 0 {
		firstTs = bars[0].Time
		last := bars[len(bars)-1]
		lastTs = last.Time
		lastClose = last.Close
		lastVol = last.Volume
	}
	return `W/"` + sym + ":" + tf + ":" +
		strconv.Itoa(len(bars)) + ":" +
		strconv.FormatInt(firstTs, 10) + ":" +
		strconv.FormatInt(lastTs, 10) + ":" +
		strconv.FormatFloat(lastClose, 'f', 6, 64) + ":" +
		strconv.FormatFloat(lastVol, 'f', 4, 64) + ":" +
		strconv.FormatFloat(lastPrice, 'f', 6, 64) + `"`
}

func (m *MarketHandlers) HandleDiagnostics(w http.ResponseWriter, r *http.Request) {
	activeClients, totalFrames, droppedSlow := m.hub.Stats()
	writeJSON(w, http.StatusOK, map[string]any{
		"server_ts_ms":   time.Now().UnixMilli(),
		"providers":      m.eng.ProviderStatuses(),
		"active_clients": activeClients,
		"total_frames":   totalFrames,
		"dropped_slow":   droppedSlow,
	})
}

func (m *MarketHandlers) HandleWebSocket(w http.ResponseWriter, r *http.Request) {
	m.hub.ServeWS(w, r, CurrentUser(r.Context()), m.api.ClientIP(r))
}
