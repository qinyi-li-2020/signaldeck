package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"market-telemetry-platform/backend-go/internal/catalog"
	"market-telemetry-platform/backend-go/internal/credentials"
	"market-telemetry-platform/backend-go/internal/feed"
	"market-telemetry-platform/backend-go/internal/intel"
)

type IntegrationsHandlers struct {
	api        *API
	credsStore *credentials.Store
	alpaca     *feed.AlpacaProvider
	oanda      *feed.OandaProvider
	intelSvc   *intel.Service
	cat        *catalog.Service
}

func NewIntegrationsHandlers(
	api *API,
	credsStore *credentials.Store,
	alpaca *feed.AlpacaProvider,
	oanda *feed.OandaProvider,
	intelSvc *intel.Service,
	cat *catalog.Service,
) *IntegrationsHandlers {
	return &IntegrationsHandlers{
		api:        api,
		credsStore: credsStore,
		alpaca:     alpaca,
		oanda:      oanda,
		intelSvc:   intelSvc,
		cat:        cat,
	}
}

func (h *IntegrationsHandlers) applyLiveCredentials(ctx context.Context) {
	alpacaCreds, _, _ := h.credsStore.ResolveAlpaca(ctx)
	oandaCreds, _, _ := h.credsStore.ResolveOanda(ctx)

	if h.alpaca != nil {
		h.alpaca.UpdateCredentials(alpacaCreds.APIKey, alpacaCreds.APISecret, alpacaCreds.DataFeed)
	}
	if h.oanda != nil {
		h.oanda.UpdateCredentials(oandaCreds.APIToken, oandaCreds.AccountID, oandaCreds.Env)
	}
	if h.intelSvc != nil {
		h.intelSvc.UpdateAlpacaCredentials(alpacaCreds.APIKey, alpacaCreds.APISecret)
	}
	if h.cat != nil {
		h.cat.UpdateCredentials(
			alpacaCreds.APIKey,
			alpacaCreds.APISecret,
			oandaCreds.APIToken,
			oandaCreds.AccountID,
			oandaCreds.Env,
		)
		go func() {
			refreshCtx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
			defer cancel()
			h.cat.Refresh(refreshCtx)
		}()
	}
}

func (h *IntegrationsHandlers) buildStatusPayload(ctx context.Context) map[string]any {
	alpacaCreds, alpacaMeta, _ := h.credsStore.ResolveAlpaca(ctx)
	oandaCreds, oandaMeta, _ := h.credsStore.ResolveOanda(ctx)

	var alpacaStatus feed.ProviderStatus
	if h.alpaca != nil {
		alpacaStatus = h.alpaca.Status()
	}
	var oandaStatus feed.ProviderStatus
	if h.oanda != nil {
		oandaStatus = h.oanda.Status()
	}

	return map[string]any{
		"alpaca": map[string]any{
			"configured":      alpacaCreds.Configured(),
			"source":          alpacaMeta.Source,
			"api_key_masked":  credentials.MaskSecret(alpacaCreds.APIKey),
			"has_secret":      alpacaCreds.APISecret != "",
			"data_feed":       alpacaCreds.DataFeed,
			"updated_by":      alpacaMeta.UpdatedBy,
			"updated_at":      alpacaMeta.UpdatedAt,
			"provider_status": alpacaStatus,
		},
		"oanda": map[string]any{
			"configured":         oandaCreds.Configured(),
			"source":             oandaMeta.Source,
			"account_id_masked":  credentials.MaskSecret(oandaCreds.AccountID),
			"has_token":          oandaCreds.APIToken != "",
			"env":                oandaCreds.Env,
			"updated_by":         oandaMeta.UpdatedBy,
			"updated_at":         oandaMeta.UpdatedAt,
			"provider_status":    oandaStatus,
		},
	}
}

// HandleGetIntegrations returns masked status & live stream health for Alpaca and OANDA.
func (h *IntegrationsHandlers) HandleGetIntegrations(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.buildStatusPayload(r.Context()))
}

// HandleSaveAlpaca encrypts & persists Alpaca credentials and hot-reloads the live feed.
func (h *IntegrationsHandlers) HandleSaveAlpaca(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	var body struct {
		APIKey    string `json:"api_key"`
		APISecret string `json:"api_secret"`
		DataFeed  string `json:"data_feed"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	saved, err := h.credsStore.SaveAlpaca(r.Context(), credentials.AlpacaCreds{
		APIKey:    body.APIKey,
		APISecret: body.APISecret,
		DataFeed:  body.DataFeed,
	}, u.Username)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	h.applyLiveCredentials(r.Context())
	h.api.authClient.RecordAudit(r.Context(), "market_integration_update", &u.ID, u.Username, h.api.ClientIP(r), map[string]any{
		"provider":  "alpaca",
		"data_feed": saved.DataFeed,
	})
	writeJSON(w, http.StatusOK, h.buildStatusPayload(r.Context()))
}

// HandleSaveOanda encrypts & persists OANDA credentials and hot-reloads the live pricing stream.
func (h *IntegrationsHandlers) HandleSaveOanda(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	var body struct {
		APIToken  string `json:"api_token"`
		AccountID string `json:"account_id"`
		Env       string `json:"env"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	saved, err := h.credsStore.SaveOanda(r.Context(), credentials.OandaCreds{
		APIToken:  body.APIToken,
		AccountID: body.AccountID,
		Env:       body.Env,
	}, u.Username)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	h.applyLiveCredentials(r.Context())
	h.api.authClient.RecordAudit(r.Context(), "market_integration_update", &u.ID, u.Username, h.api.ClientIP(r), map[string]any{
		"provider": "oanda",
		"env":      saved.Env,
	})
	writeJSON(w, http.StatusOK, h.buildStatusPayload(r.Context()))
}

// HandleDeleteIntegration removes DB-stored keys (falling back to env/SOPS if present) and hot-reloads.
func (h *IntegrationsHandlers) HandleDeleteIntegration(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	provider := strings.ToLower(strings.TrimSpace(chi.URLParam(r, "provider")))
	if provider != credentials.ProviderAlpaca && provider != credentials.ProviderOanda {
		writeError(w, http.StatusBadRequest, "unknown provider (expected alpaca or oanda)")
		return
	}
	if err := h.credsStore.Delete(r.Context(), provider); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to clear credentials")
		return
	}
	h.applyLiveCredentials(r.Context())
	h.api.authClient.RecordAudit(r.Context(), "market_integration_delete", &u.ID, u.Username, h.api.ClientIP(r), map[string]any{
		"provider": provider,
	})
	writeJSON(w, http.StatusOK, h.buildStatusPayload(r.Context()))
}

// HandleTestIntegration validates provided (or currently active) Alpaca/OANDA credentials live.
func (h *IntegrationsHandlers) HandleTestIntegration(w http.ResponseWriter, r *http.Request) {
	provider := strings.ToLower(strings.TrimSpace(chi.URLParam(r, "provider")))
	testCtx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()

	switch provider {
	case credentials.ProviderAlpaca:
		var body struct {
			APIKey    string `json:"api_key"`
			APISecret string `json:"api_secret"`
			DataFeed  string `json:"data_feed"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body)
		existing, _, _ := h.credsStore.ResolveAlpaca(r.Context())
		key := strings.TrimSpace(body.APIKey)
		sec := strings.TrimSpace(body.APISecret)
		df := strings.TrimSpace(body.DataFeed)
		if key == "" {
			key = existing.APIKey
		}
		if sec == "" {
			sec = existing.APISecret
		}
		if df == "" {
			df = existing.DataFeed
		}
		if err := feed.TestAlpacaCredentials(testCtx, h.api.cfg.AlpacaRESTURL, key, sec, df); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "Alpaca credentials verified successfully"})

	case credentials.ProviderOanda:
		var body struct {
			APIToken  string `json:"api_token"`
			AccountID string `json:"account_id"`
			Env       string `json:"env"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body)
		existing, _, _ := h.credsStore.ResolveOanda(r.Context())
		tok := strings.TrimSpace(body.APIToken)
		acct := strings.TrimSpace(body.AccountID)
		envName := strings.TrimSpace(body.Env)
		if tok == "" {
			tok = existing.APIToken
		}
		if acct == "" {
			acct = existing.AccountID
		}
		if envName == "" {
			envName = existing.Env
		}
		if err := feed.TestOandaCredentials(testCtx, tok, acct, envName); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "OANDA v20 credentials verified successfully"})

	default:
		writeError(w, http.StatusBadRequest, "unknown provider (expected alpaca or oanda)")
	}
}
