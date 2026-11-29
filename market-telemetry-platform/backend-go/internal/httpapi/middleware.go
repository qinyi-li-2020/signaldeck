package httpapi

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strings"

	"market-telemetry-platform/backend-go/internal/authclient"
	"market-telemetry-platform/backend-go/internal/config"
)

type ctxKey string

const (
	ctxUserKey ctxKey = "momology_user"
)

type API struct {
	cfg        config.Config
	authClient *authclient.Client
}

func NewAPI(cfg config.Config, authClient *authclient.Client) *API {
	return &API{cfg: cfg, authClient: authClient}
}

func (a *API) OptionalAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(authclient.SessionCookieName)
		if err == nil && c.Value != "" {
			if user, err := a.authClient.ValidateSession(r.Context(), c.Value); err == nil && user != nil {
				ctx := context.WithValue(r.Context(), ctxUserKey, user)
				r = r.WithContext(ctx)
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *API) RequirePermission(app, perm string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			u := CurrentUser(r.Context())
			if u == nil {
				writeError(w, http.StatusUnauthorized, "authentication required")
				return
			}
			if !u.HasPermission(app, perm) {
				a.authClient.RecordAudit(r.Context(), "perm_denied", &u.ID, u.Username, a.ClientIP(r), map[string]any{
					"app":        app,
					"permission": perm,
					"path":       r.URL.Path,
				})
				writeError(w, http.StatusForbidden, "missing required permission: "+app+":"+perm)
				return
			}
			if app == authclient.AppMarkets && a.authClient.RequireMFAForMarkets() && (!u.TOTPEnabled || !u.MFAVerified) {
				writeError(w, http.StatusForbidden, "2FA (TOTP) verification is required for markets access")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func (a *API) RequireSuperadmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := CurrentUser(r.Context())
		if u == nil {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		if !u.IsSuperadmin {
			a.authClient.RecordAudit(r.Context(), "perm_denied", &u.ID, u.Username, a.ClientIP(r), map[string]any{
				"required": "superadmin",
				"path":     r.URL.Path,
			})
			writeError(w, http.StatusForbidden, "superadmin permission required")
			return
		}
		if u.TOTPEnabled && !u.MFAVerified {
			writeError(w, http.StatusForbidden, "2FA verification required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *API) ClientIP(r *http.Request) string {
	if a.cfg.TrustProxyHeaders {
		if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
			return cf
		}
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			first := strings.TrimSpace(strings.Split(xff, ",")[0])
			if first != "" {
				return first
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func CurrentUser(ctx context.Context) *authclient.User {
	u, _ := ctx.Value(ctxUserKey).(*authclient.User)
	return u
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
