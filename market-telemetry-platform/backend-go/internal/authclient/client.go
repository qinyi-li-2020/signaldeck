package authclient

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	AppMarkets = "markets"

	PermViewer        = "viewer"
	PermLiveStream    = "live_stream"
	PermWatchlistEdit = "watchlist_edit"
	PermAdmin         = "admin"

	SessionCookieName = "momology_session"
)

type User struct {
	ID           uuid.UUID           `json:"id"`
	Username     string              `json:"username"`
	DisplayName  string              `json:"display_name"`
	IsSuperadmin bool                `json:"is_superadmin"`
	TOTPEnabled  bool                `json:"totp_enabled"`
	MFAVerified  bool                `json:"mfa_verified"`
	Disabled     bool                `json:"disabled"`
	Permissions  map[string][]string `json:"permissions"`
	CreatedAt    time.Time           `json:"created_at"`
}

func (u *User) HasPermission(app, perm string) bool {
	if u == nil || u.Disabled {
		return false
	}
	if u.IsSuperadmin {
		return true
	}
	for _, p := range u.Permissions[app] {
		if p == perm || p == PermAdmin {
			return true
		}
	}
	return false
}

type Client struct {
	baseURL              string
	requireMFAForMarkets bool
	httpClient           *http.Client
	logger               *slog.Logger
}

func New(baseURL string, requireMFAForMarkets bool, logger *slog.Logger) *Client {
	clean := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if clean == "" {
		clean = "http://auth-service:8082"
	}
	return &Client{
		baseURL:              clean,
		requireMFAForMarkets: requireMFAForMarkets,
		httpClient: &http.Client{
			Timeout: 3 * time.Second,
			Transport: &http.Transport{
				MaxIdleConns:        32,
				MaxIdleConnsPerHost: 32,
				IdleConnTimeout:     60 * time.Second,
			},
		},
		logger: logger.With("component", "authclient"),
	}
}

func (c *Client) RequireMFAForMarkets() bool {
	return c.requireMFAForMarkets
}

func (c *Client) CanAccessLiveUSMarkets(u *User) bool {
	if u == nil || !u.HasPermission(AppMarkets, PermLiveStream) {
		return false
	}
	if c.requireMFAForMarkets && (!u.TOTPEnabled || !u.MFAVerified) {
		return false
	}
	return true
}

func (c *Client) ValidateSession(ctx context.Context, rawToken string) (*User, error) {
	if strings.TrimSpace(rawToken) == "" {
		return nil, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/api/v1/auth/me", nil)
	if err != nil {
		return nil, err
	}
	req.AddCookie(&http.Cookie{Name: SessionCookieName, Value: rawToken})

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, nil
	}

	var payload struct {
		User *User `json:"user"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	if payload.User == nil || payload.User.Disabled {
		return nil, nil
	}
	return payload.User, nil
}

// RecordAudit forwards an audit entry asynchronously to auth-service without blocking hot paths.
func (c *Client) RecordAudit(_ context.Context, eventType string, userID *uuid.UUID, username, ip string, details map[string]any) {
	body, err := json.Marshal(map[string]any{
		"event_type": eventType,
		"user_id":    userID,
		"username":   username,
		"ip_address": ip,
		"details":    details,
	})
	if err != nil {
		return
	}
	go func() {
		reqCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, c.baseURL+"/internal/audit", bytes.NewReader(body))
		if err != nil {
			return
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := c.httpClient.Do(req)
		if err != nil {
			c.logger.Debug("failed to forward audit entry to auth-service", "event", eventType, "err", err)
			return
		}
		_ = resp.Body.Close()
	}()
}
