package httpapi

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
)

func NewRouter(api *API) http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(strictCORS(api.cfg.AllowedOrigins))
	r.Use(api.OptionalAuth)

	// Internal-only endpoint for sibling containers to append audit entries without DB credentials
	r.Post("/internal/audit", api.HandleInternalAudit)

	r.Route("/api/v1", func(r chi.Router) {
		r.Get("/health", api.HandleHealth)

		// Shared Momology SSO, TOTP 2FA, Sessions & Invites
		r.Route("/auth", func(r chi.Router) {
			r.Get("/me", api.HandleAuthMe)
			r.Post("/login", api.HandleLogin)
			r.Post("/logout", api.HandleLogout)
			r.Get("/invites/preview", api.HandlePreviewInvite)
			r.Post("/invites/accept", api.HandleAcceptInvite)

			r.Group(func(r chi.Router) {
				r.Use(api.RequireAuth)
				r.Patch("/profile", api.HandleUpdateProfile)
				r.Post("/password", api.HandleChangePassword)
				r.Post("/mfa/setup", api.HandleBeginTOTPSetup)
				r.Post("/mfa/confirm", api.HandleConfirmTOTPSetup)
				r.Post("/mfa/disable", api.HandleDisableTOTP)
				r.Post("/recovery-codes/regenerate", api.HandleRegenerateRecoveryCodes)
				r.Get("/sessions", api.HandleListOwnSessions)
				r.Delete("/sessions/{id}", api.HandleRevokeOwnSession)
				r.Post("/sessions/revoke-others", api.HandleRevokeOtherSessions)
			})

			r.Group(func(r chi.Router) {
				r.Use(api.RequireAnyAdmin)
				r.Get("/invites", api.HandleListInvites)
				r.Post("/invites", api.HandleCreateInvite)
				r.Delete("/invites/{id}", api.HandleRevokeInvite)
			})
		})

		// Admin: Users, generic per-app RBAC, sessions, MFA reset, and security audit log
		r.Group(func(r chi.Router) {
			r.Use(api.RequireAnyAdmin)
			r.Get("/users", api.HandleListUsers)
			r.Post("/users", api.HandleCreateUser)
			r.Patch("/users/{id}", api.HandleUpdateUser)
			r.Delete("/users/{id}", api.HandleDeleteUser)
			r.Post("/users/{id}/revoke-sessions", api.HandleAdminRevokeUserSessions)
			r.Post("/users/{id}/reset-mfa", api.HandleAdminResetUserMFA)
			r.Get("/audit", api.HandleListAudit)
		})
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
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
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
