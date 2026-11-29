package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"momology-auth-service/internal/auth"
)

func (a *API) buildAuthPayload(r *http.Request, u *auth.User) map[string]any {
	remainingCodes := 0
	if u != nil && u.TOTPEnabled {
		remainingCodes = a.authSvc.CountRemainingRecoveryCodes(r.Context(), u.ID)
	}
	isMarketsAdmin := u != nil && u.HasPermission(auth.AppMarkets, auth.PermAdmin)
	isCoffeeAdmin := u != nil && u.HasPermission(auth.AppCoffee, auth.PermAdmin)
	isAIAdmin := u != nil && u.HasPermission(auth.AppAI, auth.PermAdmin)
	return map[string]any{
		"user":                     u,
		"can_live_us":              a.authSvc.CanAccessLiveUSMarkets(u),
		"can_edit_watchlist":       u != nil && u.HasPermission(auth.AppMarkets, auth.PermWatchlistEdit),
		"is_markets_admin":         isMarketsAdmin,
		"can_edit_coffee":          u != nil && u.HasPermission(auth.AppCoffee, auth.PermEditor),
		"is_coffee_admin":          isCoffeeAdmin,
		"can_ai_gemini":            u != nil && u.HasPermission(auth.AppAI, auth.PermAIGemini),
		"can_ai_codex":             u != nil && u.HasPermission(auth.AppAI, auth.PermAICodex),
		"is_ai_admin":              isAIAdmin,
		"is_any_admin":             u != nil && u.HasAnyAdmin(),
		"is_superadmin":            u != nil && u.IsSuperadmin,
		"require_mfa_for_markets":  a.authSvc.RequireMFAForMarkets(),
		"recovery_codes_remaining": remainingCodes,
		"branding": map[string]string{
			"site_name":   a.cfg.SiteName,
			"root_domain": a.cfg.RootDomain,
		},
	}
}

func (a *API) HandleAuthMe(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	writeJSON(w, http.StatusOK, a.buildAuthPayload(r, u))
}

func (a *API) HandleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
		TOTPCode string `json:"totp_code"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	token, user, err := a.authSvc.Authenticate(r.Context(), body.Username, body.Password, body.TOTPCode, a.ClientIP(r), r.UserAgent())
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrMFARequired):
			writeJSON(w, http.StatusAccepted, map[string]any{
				"mfa_required": true,
				"message":      "Enter the 6-digit code from your authenticator app or a recovery backup code",
			})
			return
		case errors.Is(err, auth.ErrRateLimited):
			writeError(w, http.StatusTooManyRequests, err.Error())
			return
		case errors.Is(err, auth.ErrInvalidTOTP):
			writeError(w, http.StatusUnauthorized, err.Error())
			return
		case errors.Is(err, auth.ErrUserDisabled):
			writeError(w, http.StatusForbidden, err.Error())
			return
		default:
			writeError(w, http.StatusUnauthorized, "invalid username or password")
			return
		}
	}

	a.SetSessionCookie(w, token)
	writeJSON(w, http.StatusOK, a.buildAuthPayload(r, user))
}

func (a *API) HandleLogout(w http.ResponseWriter, r *http.Request) {
	_ = a.authSvc.Logout(r.Context(), CurrentToken(r.Context()), a.ClientIP(r), CurrentUser(r.Context()))
	a.ClearSessionCookie(w)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *API) HandleChangePassword(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	var body struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if err := a.authSvc.ChangeOwnPassword(r.Context(), u.ID, body.CurrentPassword, body.NewPassword, a.ClientIP(r)); err != nil {
		if errors.Is(err, auth.ErrInvalidCredentials) {
			writeError(w, http.StatusUnauthorized, "current password is incorrect")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *API) HandleBeginTOTPSetup(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	secret, uri, err := a.authSvc.BeginTOTPSetup(r.Context(), u)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to initialize 2FA setup")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"secret":      secret,
		"otpauth_uri": uri,
	})
}

func (a *API) HandleConfirmTOTPSetup(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	var body struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	codes, err := a.authSvc.ConfirmTOTPSetup(r.Context(), u, CurrentToken(r.Context()), body.Code, a.ClientIP(r))
	if err != nil {
		if errors.Is(err, auth.ErrInvalidTOTP) {
			writeError(w, http.StatusUnauthorized, "invalid 6-digit code")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"totp_enabled":   true,
		"recovery_codes": codes,
	})
}

func (a *API) HandleDisableTOTP(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	var body struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if err := a.authSvc.DisableTOTP(r.Context(), u, body.Password, body.Code, a.ClientIP(r)); err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "totp_enabled": false})
}

func (a *API) HandleListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := a.authSvc.ListUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list users")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (a *API) HandleCreateUser(w http.ResponseWriter, r *http.Request) {
	var in auth.CreateUserInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	u, err := a.authSvc.CreateUser(r.Context(), CurrentUser(r.Context()), in, a.ClientIP(r))
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrConflict):
			writeError(w, http.StatusConflict, err.Error())
		case errors.Is(err, auth.ErrForbidden):
			writeError(w, http.StatusForbidden, err.Error())
		default:
			writeError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"user": u})
}

func (a *API) HandleUpdateUser(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	var in auth.UpdateUserPermissionsInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	u, err := a.authSvc.UpdateUser(r.Context(), CurrentUser(r.Context()), id, in, a.ClientIP(r))
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		case errors.Is(err, auth.ErrForbidden):
			writeError(w, http.StatusForbidden, err.Error())
		default:
			writeError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": u})
}

func (a *API) HandleDeleteUser(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	if err := a.authSvc.DeleteUser(r.Context(), CurrentUser(r.Context()), id, a.ClientIP(r)); err != nil {
		switch {
		case errors.Is(err, auth.ErrNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		case errors.Is(err, auth.ErrForbidden):
			writeError(w, http.StatusForbidden, err.Error())
		default:
			writeError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *API) HandleListAudit(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	entries, err := a.authSvc.ListRecentAudit(r.Context(), limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load audit log")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}
