package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"market-telemetry-platform/backend-go/internal/engine"
	"market-telemetry-platform/backend-go/internal/feed"
	"market-telemetry-platform/backend-go/internal/intel"
)

type IntelHandlers struct {
	api   *API
	eng   *engine.Engine
	intel *intel.Service
}

func NewIntelHandlers(api *API, eng *engine.Engine, intelSvc *intel.Service) *IntelHandlers {
	return &IntelHandlers{
		api:   api,
		eng:   eng,
		intel: intelSvc,
	}
}

func (h *IntelHandlers) HandleSymbolIntel(w http.ResponseWriter, r *http.Request) {
	sym := strings.ToUpper(strings.TrimSpace(chi.URLParam(r, "symbol")))
	if sym == "" || len(sym) > 20 {
		writeError(w, http.StatusBadRequest, "invalid symbol")
		return
	}

	u := CurrentUser(r.Context())
	canLiveUS := h.api.authClient.CanAccessLiveUSMarkets(u)

	// Determine asset class and provider to enforce US market data permission consistently
	prov := feed.ProviderName(strings.ToLower(strings.TrimSpace(r.URL.Query().Get("provider"))))
	ac := feed.AssetClass(strings.ToLower(strings.TrimSpace(r.URL.Query().Get("asset_class"))))
	if meta, ok := h.eng.GetSymbolMeta(sym); ok {
		prov = meta.Provider
		ac = meta.AssetClass
	} else {
		if ac == "" {
			if strings.HasSuffix(sym, "USDT") || strings.HasSuffix(sym, "USDC") {
				ac = feed.AssetCrypto
			} else if sym == "XAUUSD" {
				ac = feed.AssetCommodity
			} else {
				ac = feed.AssetEquity
			}
		}
		if prov == "" {
			switch ac {
			case feed.AssetCrypto:
				prov = feed.ProviderBinance
			case feed.AssetCommodity:
				prov = feed.ProviderOanda
			default:
				prov = feed.ProviderAlpaca
			}
		}
	}

	if ac != feed.AssetCrypto && !canLiveUS {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error":       "auth_required",
			"message":     "Sign in with markets:live_stream permission to analyze US equities, ETFs & FX/metals",
			"require_mfa": h.api.authClient.RequireMFAForMarkets(),
		})
		return
	}

	window, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("window")))
	if window == 0 {
		window = 30
	}
	topK, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("top_k")))
	if topK == 0 {
		topK = 8
	}
	scope := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("scope")))
	if scope != "related" {
		scope = "all"
	}

	res, err := h.intel.AnalyzeSymbol(r.Context(), sym, prov, ac, window, topK, scope, canLiveUS)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to compute symbol intelligence")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *IntelHandlers) HandleWatchlistRisk(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	canLiveUS := h.api.authClient.CanAccessLiveUSMarkets(u)

	res, err := h.intel.AnalyzeWatchlistRisk(r.Context(), canLiveUS)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to compute watchlist risk")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *IntelHandlers) HandleTriggerSync(w http.ResponseWriter, r *http.Request) {
	force := strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("force")), "true")
	started := h.intel.TriggerSyncAsync(force)
	writeJSON(w, http.StatusAccepted, map[string]any{
		"started": started,
		"sync":    h.intel.SyncStatus(r.Context()),
	})
}
