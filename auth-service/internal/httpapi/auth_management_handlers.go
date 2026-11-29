package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"momology-auth-service/internal/auth"
)

func (a *API) HandleUpdateProfile(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	var body struct {
		DisplayName string `json:"display_name"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	updated, err := a.authSvc.UpdateOwnProfile(r.Context(), u, body.DisplayName, a.ClientIP(r))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

func (a *API) HandleRegenerateRecoveryCodes(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	var body struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	codes, err := a.authSvc.RegenerateRecoveryCodes(r.Context(), u, body.Password, a.ClientIP(r))
	if err != nil {
		if errors.Is(err, auth.ErrInvalidCredentials) {
			writeError(w, http.StatusUnauthorized, "password is incorrect")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"recovery_codes": codes})
}

func (a *API) HandleListOwnSessions(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	sessions, err := a.authSvc.ListOwnSessions(r.Context(), u.ID, CurrentToken(r.Context()))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load active sessions")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (a *API) HandleRevokeOwnSession(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid session id")
		return
	}
	if err := a.authSvc.RevokeOwnSession(r.Context(), u, id, a.ClientIP(r)); err != nil {
		if errors.Is(err, auth.ErrNotFound) {
			writeError(w, http.StatusNotFound, "session not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to revoke session")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *API) HandleRevokeOtherSessions(w http.ResponseWriter, r *http.Request) {
	u := CurrentUser(r.Context())
	count, err := a.authSvc.RevokeOtherSessions(r.Context(), u, CurrentToken(r.Context()), a.ClientIP(r))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to revoke other sessions")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "revoked_count": count})
}

func (a *API) HandleAdminRevokeUserSessions(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	count, err := a.authSvc.AdminRevokeUserSessions(r.Context(), CurrentUser(r.Context()), id, a.ClientIP(r))
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		case errors.Is(err, auth.ErrForbidden):
			writeError(w, http.StatusForbidden, err.Error())
		default:
			writeError(w, http.StatusInternalServerError, "failed to revoke user sessions")
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "revoked_count": count})
}

func (a *API) HandleAdminResetUserMFA(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	if err := a.authSvc.AdminResetUserMFA(r.Context(), CurrentUser(r.Context()), id, a.ClientIP(r)); err != nil {
		switch {
		case errors.Is(err, auth.ErrNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		case errors.Is(err, auth.ErrForbidden):
			writeError(w, http.StatusForbidden, err.Error())
		default:
			writeError(w, http.StatusInternalServerError, "failed to reset MFA")
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- Invite Links ---

func (a *API) HandleListInvites(w http.ResponseWriter, r *http.Request) {
	invites, err := a.authSvc.ListInvites(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list invites")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"invites": invites})
}

func (a *API) HandleCreateInvite(w http.ResponseWriter, r *http.Request) {
	var in auth.CreateInviteInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	rawToken, info, err := a.authSvc.CreateInvite(r.Context(), CurrentUser(r.Context()), in, a.ClientIP(r))
	if err != nil {
		if errors.Is(err, auth.ErrForbidden) {
			writeError(w, http.StatusForbidden, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":  rawToken,
		"invite": info,
	})
}

func (a *API) HandleRevokeInvite(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid invite id")
		return
	}
	if err := a.authSvc.RevokeInvite(r.Context(), CurrentUser(r.Context()), id, a.ClientIP(r)); err != nil {
		if errors.Is(err, auth.ErrNotFound) {
			writeError(w, http.StatusNotFound, "invite not found or already closed")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to revoke invite")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *API) HandlePreviewInvite(w http.ResponseWriter, r *http.Request) {
	token := r.URL.Query().Get("token")
	info, err := a.authSvc.PreviewInvite(r.Context(), token)
	if err != nil {
		writeError(w, http.StatusNotFound, auth.ErrInviteInvalid.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"invite": info})
}

func (a *API) HandleAcceptInvite(w http.ResponseWriter, r *http.Request) {
	var in auth.AcceptInviteInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	sessionToken, user, err := a.authSvc.AcceptInvite(r.Context(), in, a.ClientIP(r), r.UserAgent())
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrRateLimited):
			writeError(w, http.StatusTooManyRequests, err.Error())
		case errors.Is(err, auth.ErrConflict):
			writeError(w, http.StatusConflict, err.Error())
		case errors.Is(err, auth.ErrInviteInvalid):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			writeError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	a.SetSessionCookie(w, sessionToken)
	writeJSON(w, http.StatusCreated, a.buildAuthPayload(r, user))
}
