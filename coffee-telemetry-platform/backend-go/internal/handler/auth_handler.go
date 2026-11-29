package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"coffee-telemetry-platform/backend-go/internal/db"
	"coffee-telemetry-platform/backend-go/internal/service"
)

const (
	sessionCookieName         = "coffee_session"
	momologySessionCookieName = "momology_session"
)

type authContextKey struct{}

func withCurrentUser(ctx context.Context, user db.PublicUser) context.Context {
	return context.WithValue(ctx, authContextKey{}, user)
}

func CurrentUser(ctx context.Context) (db.PublicUser, bool) {
	u, ok := ctx.Value(authContextKey{}).(db.PublicUser)
	return u, ok
}

func (h *BrewHandler) setSessionCookie(w http.ResponseWriter, rawToken string, expiresAt time.Time) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    rawToken,
		Path:     "/",
		Expires:  expiresAt,
		MaxAge:   int(time.Until(expiresAt).Seconds()),
		HttpOnly: true,
		Secure:   h.cfg.AuthCookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *BrewHandler) clearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		Expires:  time.Unix(0, 0),
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.cfg.AuthCookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

// OptionalAuth attaches the authenticated user to the request context if a valid session cookie is present.
// Checks unified .momology.xyz SSO (`momology_session`) first, falling back to legacy `coffee_session`.
func (h *BrewHandler) OptionalAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookie, err := r.Cookie(momologySessionCookieName); err == nil && cookie.Value != "" {
			if user, ok := h.svc.ValidateMomologySession(r.Context(), cookie.Value); ok {
				r = r.WithContext(withCurrentUser(r.Context(), user))
				next.ServeHTTP(w, r)
				return
			}
		}
		if cookie, err := r.Cookie(sessionCookieName); err == nil && cookie.Value != "" {
			if user, valErr := h.svc.ValidateSession(r.Context(), cookie.Value); valErr == nil {
				r = r.WithContext(withCurrentUser(r.Context(), user))
			}
		}
		next.ServeHTTP(w, r)
	})
}

// RequireAuth blocks unauthenticated guests (401) and viewers without coffee:editor/admin permission (403).
func (h *BrewHandler) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := CurrentUser(r.Context())
		if !ok {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		if user.Role != "admin" && user.Role != "editor" {
			writeError(w, http.StatusForbidden, "coffee editor permission required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// RequireAdmin blocks unauthenticated guests (401) and non-admin editors (403).
func (h *BrewHandler) RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := CurrentUser(r.Context())
		if !ok {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		if user.Role != "admin" {
			writeError(w, http.StatusForbidden, "admin permission required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *BrewHandler) AuthMe(w http.ResponseWriter, r *http.Request) {
	user, ok := CurrentUser(r.Context())
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{
			"authenticated": false,
			"user":          nil,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"user":          user,
	})
}

func (h *BrewHandler) Login(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	user, rawToken, expiresAt, err := h.svc.Authenticate(r.Context(), body.Username, body.Password)
	if err != nil {
		if errors.Is(err, service.ErrInvalidCredentials) {
			writeError(w, http.StatusUnauthorized, "invalid username or password")
			return
		}
		h.logger.Error("login failed", "error", err)
		writeError(w, http.StatusInternalServerError, "login failed")
		return
	}

	h.setSessionCookie(w, rawToken, expiresAt)
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"user":          user,
	})
}

func (h *BrewHandler) Logout(w http.ResponseWriter, r *http.Request) {
	if cookie, err := r.Cookie(sessionCookieName); err == nil && cookie.Value != "" {
		_ = h.svc.Logout(r.Context(), cookie.Value)
	}
	h.clearSessionCookie(w)
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": false,
		"user":          nil,
	})
}

func (h *BrewHandler) ChangePassword(w http.ResponseWriter, r *http.Request) {
	user, ok := CurrentUser(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}

	var body struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	if err := h.svc.ChangeOwnPassword(r.Context(), user.ID, body.CurrentPassword, body.NewPassword); err != nil {
		switch {
		case errors.Is(err, service.ErrInvalidCredentials):
			writeError(w, http.StatusUnauthorized, "current password is incorrect")
		case errors.Is(err, service.ErrInvalidUserInput):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			h.logger.Error("failed to change password", "user_id", user.ID, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to change password")
		}
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *BrewHandler) ListUsers(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListUsers(r.Context())
	if err != nil {
		h.logger.Error("failed to list users", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to list users")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *BrewHandler) CreateUser(w http.ResponseWriter, r *http.Request) {
	var body service.CreateUserInput
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	user, err := h.svc.CreateUser(r.Context(), body)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrInvalidUserInput):
			writeError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, service.ErrUserAlreadyExists):
			writeError(w, http.StatusConflict, err.Error())
		default:
			h.logger.Error("failed to create user", "error", err)
			writeError(w, http.StatusInternalServerError, "failed to create user")
		}
		return
	}
	writeJSON(w, http.StatusCreated, user)
}

func (h *BrewHandler) UpdateUser(w http.ResponseWriter, r *http.Request) {
	targetID, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}

	var body service.UpdateUserInput
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	updated, err := h.svc.UpdateUser(r.Context(), targetID, body)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrUserNotFound):
			writeError(w, http.StatusNotFound, "user not found")
		case errors.Is(err, service.ErrInvalidUserInput), errors.Is(err, service.ErrLastAdminProtected):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			h.logger.Error("failed to update user", "user_id", targetID, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to update user")
		}
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (h *BrewHandler) DeleteUser(w http.ResponseWriter, r *http.Request) {
	actor, ok := CurrentUser(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	targetID, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}

	if err := h.svc.DeleteUser(r.Context(), actor.ID, targetID); err != nil {
		switch {
		case errors.Is(err, service.ErrUserNotFound):
			writeError(w, http.StatusNotFound, "user not found")
		case errors.Is(err, service.ErrCannotDeleteSelf), errors.Is(err, service.ErrLastAdminProtected):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			h.logger.Error("failed to delete user", "user_id", targetID, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to delete user")
		}
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
