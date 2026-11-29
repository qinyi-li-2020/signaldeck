package httpapi

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"

	"momology-auth-service/internal/auth"
	"momology-auth-service/internal/config"
)

type ctxKey string

const (
	ctxUserKey  ctxKey = "momology_user"
	ctxTokenKey ctxKey = "momology_token"
)

type API struct {
	cfg     config.Config
	authSvc *auth.Service
}

func NewAPI(cfg config.Config, authSvc *auth.Service) *API {
	return &API{cfg: cfg, authSvc: authSvc}
}

func (a *API) HandleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "ok",
		"service":      "auth-service",
		"server_ts_ms": time.Now().UnixMilli(),
	})
}

// HandleInternalAudit accepts fire-and-forget audit events from sibling services on internal Docker networks.
func (a *API) HandleInternalAudit(w http.ResponseWriter, r *http.Request) {
	var body struct {
		EventType string         `json:"event_type"`
		UserID    *uuid.UUID     `json:"user_id"`
		Username  string         `json:"username"`
		IPAddress string         `json:"ip_address"`
		Details   map[string]any `json:"details"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	ev := strings.TrimSpace(body.EventType)
	if ev == "" || len(ev) > 64 {
		writeError(w, http.StatusBadRequest, "event_type is required")
		return
	}
	ip := strings.TrimSpace(body.IPAddress)
	if ip == "" {
		ip = a.ClientIP(r)
	}
	a.authSvc.RecordAudit(r.Context(), ev, body.UserID, strings.TrimSpace(body.Username), ip, body.Details)
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true})
}

func (a *API) OptionalAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(auth.SessionCookieName)
		if err == nil && c.Value != "" {
			if user, err := a.authSvc.ValidateSession(r.Context(), c.Value); err == nil && user != nil {
				ctx := context.WithValue(r.Context(), ctxUserKey, user)
				ctx = context.WithValue(ctx, ctxTokenKey, c.Value)
				r = r.WithContext(ctx)
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *API) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if CurrentUser(r.Context()) == nil {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *API) RequireAnyAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := CurrentUser(r.Context())
		if u == nil {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		if !u.HasAnyAdmin() {
			writeError(w, http.StatusForbidden, "admin permission required")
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

func (a *API) SetSessionCookie(w http.ResponseWriter, rawToken string) {
	cookie := &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    rawToken,
		Path:     "/",
		HttpOnly: true,
		Secure:   a.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(a.cfg.SessionTTL.Seconds()),
		Expires:  time.Now().Add(a.cfg.SessionTTL),
	}
	if a.cfg.CookieDomain != "" {
		cookie.Domain = a.cfg.CookieDomain
	}
	http.SetCookie(w, cookie)
}

func (a *API) ClearSessionCookie(w http.ResponseWriter) {
	cookie := &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   a.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
	}
	if a.cfg.CookieDomain != "" {
		cookie.Domain = a.cfg.CookieDomain
	}
	http.SetCookie(w, cookie)
}

func CurrentUser(ctx context.Context) *auth.User {
	u, _ := ctx.Value(ctxUserKey).(*auth.User)
	return u
}

func CurrentToken(ctx context.Context) string {
	t, _ := ctx.Value(ctxTokenKey).(string)
	return t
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
