package httpapi

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"market-telemetry-platform/backend-go/internal/authclient"
)

func NewRouter(api *API, markets *MarketHandlers, intelHandlers *IntelHandlers, integrations *IntegrationsHandlers) http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(strictCORS(api.cfg.AllowedOrigins))
	r.Use(api.OptionalAuth)

	r.Route("/api/v1", func(r chi.Router) {
		r.Get("/health", markets.HandleHealth)
		r.Get("/watchlist", markets.HandleGetWatchlist)
		r.Get("/watchlist/sparklines", markets.HandleGetWatchlistSparklines)
		r.Get("/catalog/search", markets.HandleCatalogSearch)
		r.Get("/bars", markets.HandleGetBars)
		r.Get("/diagnostics", markets.HandleDiagnostics)
		r.Get("/ws", markets.HandleWebSocket)

		// Markets Intelligence (deterministic 30d trend, historical analogs, peers, news & risk)
		if intelHandlers != nil {
			r.Get("/intel/symbol/{symbol}", intelHandlers.HandleSymbolIntel)
			r.Get("/intel/watchlist-risk", intelHandlers.HandleWatchlistRisk)
		}

		// Watchlist management (requires markets:watchlist_edit or markets:admin)
		r.Group(func(r chi.Router) {
			r.Use(api.RequirePermission(authclient.AppMarkets, authclient.PermWatchlistEdit))
			r.Post("/watchlist", markets.HandleAddWatchlistSymbol)
			r.Delete("/watchlist/{symbol}", markets.HandleRemoveWatchlistSymbol)
			if intelHandlers != nil {
				r.Post("/intel/sync", intelHandlers.HandleTriggerSync)
			}
		})

		// Encrypted Market Data Integrations (superadmin-only + hot-reload)
		if integrations != nil {
			r.Group(func(r chi.Router) {
				r.Use(api.RequireSuperadmin)
				r.Get("/admin/integrations", integrations.HandleGetIntegrations)
				r.Put("/admin/integrations/alpaca", integrations.HandleSaveAlpaca)
				r.Put("/admin/integrations/oanda", integrations.HandleSaveOanda)
				r.Delete("/admin/integrations/{provider}", integrations.HandleDeleteIntegration)
				r.Post("/admin/integrations/{provider}/test", integrations.HandleTestIntegration)
			})
		}
	})

	return r
}

func strictCORS(allowed []string) func(http.Handler) http.Handler {
	allowedSet := make(map[string]struct{}, len(allowed))
	for _, o := range allowed {
		allowedSet[strings.ToLower(strings.TrimRight(o, "/"))] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := strings.TrimRight(r.Header.Get("Origin"), "/")
			if origin != "" {
				if _, ok := allowedSet[strings.ToLower(origin)]; ok {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Access-Control-Allow-Credentials", "true")
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
					w.Header().Add("Vary", "Origin")
				}
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
