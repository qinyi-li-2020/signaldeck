package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	AppMarkets = "markets"
	AppCoffee  = "coffee"
	AppAI      = "ai"

	PermViewer        = "viewer"
	PermLiveStream    = "live_stream"
	PermWatchlistEdit = "watchlist_edit"
	PermEditor        = "editor"
	PermAIGemini      = "gemini"
	PermAICodex       = "codex"
	PermAdmin         = "admin"

	SessionCookieName = "momology_session"
)

var (
	ErrInvalidCredentials = errors.New("invalid username or password")
	ErrMFARequired        = errors.New("totp 2fa code required")
	ErrInvalidTOTP        = errors.New("invalid 2fa verification code")
	ErrRateLimited        = errors.New("too many attempts, please try again later")
	ErrUserDisabled       = errors.New("account is disabled")
	ErrForbidden          = errors.New("insufficient permissions")
	ErrNotFound           = errors.New("user not found")
	ErrConflict           = errors.New("username already exists")
	ErrBadInput           = errors.New("invalid input")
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

var appSlugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

// IsValidAppSlug allows any lowercase module namespace (markets, coffee, ai, future modules)
// without maintaining a hardcoded allowlist inside auth-service.
func IsValidAppSlug(app string) bool {
	return appSlugPattern.MatchString(strings.ToLower(strings.TrimSpace(app)))
}

func (u *User) HasPermission(app, perm string) bool {
	if u == nil || u.Disabled {
		return false
	}
	if u.IsSuperadmin {
		return true
	}
	perms := u.Permissions[app]
	for _, p := range perms {
		if p == perm || p == PermAdmin {
			return true
		}
	}
	return false
}

// HasAnyAdmin dynamically returns true if the user is superadmin or holds "admin" on any app.
func (u *User) HasAnyAdmin() bool {
	if u == nil || u.Disabled {
		return false
	}
	if u.IsSuperadmin {
		return true
	}
	for _, perms := range u.Permissions {
		for _, p := range perms {
			if p == PermAdmin {
				return true
			}
		}
	}
	return false
}

type AuditEntry struct {
	ID        int64           `json:"id"`
	EventType string          `json:"event_type"`
	UserID    *uuid.UUID      `json:"user_id,omitempty"`
	Username  string          `json:"username"`
	IPAddress string          `json:"ip_address"`
	Details   json.RawMessage `json:"details"`
	CreatedAt time.Time       `json:"created_at"`
}

type Service struct {
	pool                 *pgxpool.Pool
	encKey               []byte
	sessionTTL           time.Duration
	requireMFAForMarkets bool
	totpIssuer           string
	limiter              *RateLimiter
	logger               *slog.Logger
}

func NewService(pool *pgxpool.Pool, encKey []byte, sessionTTL time.Duration, requireMFAForMarkets bool, logger *slog.Logger) *Service {
	return &Service{
		pool:                 pool,
		encKey:               encKey,
		sessionTTL:           sessionTTL,
		requireMFAForMarkets: requireMFAForMarkets,
		totpIssuer:           "Personal Server",
		limiter:              NewRateLimiter(12, 5*time.Minute),
		logger:               logger,
	}
}

func (s *Service) SetTOTPIssuer(issuer string) {
	if trimmed := strings.TrimSpace(issuer); trimmed != "" {
		s.totpIssuer = trimmed
	}
}

func (s *Service) RequireMFAForMarkets() bool {
	return s.requireMFAForMarkets
}

// CanAccessLiveUSMarkets checks both explicit permission and optional MFA enforcement.
func (s *Service) CanAccessLiveUSMarkets(u *User) bool {
	if u == nil || !u.HasPermission(AppMarkets, PermLiveStream) {
		return false
	}
	if s.requireMFAForMarkets && (!u.TOTPEnabled || !u.MFAVerified) {
		return false
	}
	return true
}

func (s *Service) EnsureInitialAdmin(ctx context.Context, username, password string) error {
	username = strings.TrimSpace(username)
	if username == "" {
		username = "admin"
	}
	if len(password) < 8 {
		return fmt.Errorf("AUTH_ADMIN_PASSWORD must be at least 8 characters")
	}

	var count int
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return fmt.Errorf("count users: %w", err)
	}
	if count > 0 {
		return nil
	}

	hash, err := HashPassword(password)
	if err != nil {
		return err
	}

	id := uuid.New()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	_, err = tx.Exec(ctx, `
		INSERT INTO users (id, username, display_name, password_hash, is_superadmin)
		VALUES ($1, $2, $3, $4, TRUE)
	`, id, username, "Admin", hash)
	if err != nil {
		return fmt.Errorf("insert initial admin: %w", err)
	}

	defaultPerms := [][2]string{
		{AppMarkets, PermViewer},
		{AppMarkets, PermLiveStream},
		{AppMarkets, PermWatchlistEdit},
		{AppMarkets, PermAdmin},
		{AppCoffee, PermViewer},
		{AppCoffee, PermEditor},
		{AppCoffee, PermAdmin},
	}
	for _, p := range defaultPerms {
		if _, err := tx.Exec(ctx, `
			INSERT INTO user_app_permissions (user_id, app, permission)
			VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
		`, id, p[0], p[1]); err != nil {
			return err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.logger.Info("seeded initial momology superadmin", "username", username)
	return nil
}

func (s *Service) Authenticate(ctx context.Context, username, password, totpCode, ip, userAgent string) (string, *User, error) {
	username = strings.TrimSpace(username)
	rateKey := strings.ToLower(ip + "|" + username)
	if !s.limiter.Allow(rateKey) {
		s.RecordAudit(ctx, "login_rate_limited", nil, username, ip, map[string]any{"reason": "too_many_attempts"})
		return "", nil, ErrRateLimited
	}

	var (
		u             User
		passwordHash  string
		totpSecretEnc []byte
	)
	err := s.pool.QueryRow(ctx, `
		SELECT id, username, display_name, password_hash, is_superadmin, totp_secret_enc, totp_enabled, disabled, created_at
		FROM users
		WHERE LOWER(username) = LOWER($1)
	`, username).Scan(
		&u.ID, &u.Username, &u.DisplayName, &passwordHash, &u.IsSuperadmin,
		&totpSecretEnc, &u.TOTPEnabled, &u.Disabled, &u.CreatedAt,
	)
	if err != nil {
		// Timing equalization on non-existent username
		_ = VerifyPassword(password, dummyArgonHash)
		s.RecordAudit(ctx, "login_fail", nil, username, ip, map[string]any{"reason": "unknown_user"})
		return "", nil, ErrInvalidCredentials
	}

	if !VerifyPassword(password, passwordHash) {
		s.RecordAudit(ctx, "login_fail", &u.ID, u.Username, ip, map[string]any{"reason": "bad_password"})
		return "", nil, ErrInvalidCredentials
	}

	if u.Disabled {
		s.RecordAudit(ctx, "login_fail", &u.ID, u.Username, ip, map[string]any{"reason": "disabled"})
		return "", nil, ErrUserDisabled
	}

	mfaVerified := false
	usedRecoveryCode := false
	if u.TOTPEnabled {
		if strings.TrimSpace(totpCode) == "" {
			return "", nil, ErrMFARequired
		}
		secret, err := DecryptSecret(s.encKey, totpSecretEnc)
		totpOK := err == nil && VerifyTOTP(secret, totpCode, time.Now())
		if !totpOK {
			recOK, recErr := s.consumeRecoveryCode(ctx, u.ID, totpCode)
			if recErr != nil || !recOK {
				s.RecordAudit(ctx, "mfa_fail", &u.ID, u.Username, ip, map[string]any{"reason": "invalid_totp_or_recovery"})
				return "", nil, ErrInvalidTOTP
			}
			usedRecoveryCode = true
		}
		mfaVerified = true
	}

	perms, err := s.loadPermissions(ctx, u.ID)
	if err != nil {
		return "", nil, err
	}
	u.Permissions = perms
	u.MFAVerified = mfaVerified

	rawToken, tokenHash, err := GenerateSessionToken()
	if err != nil {
		return "", nil, err
	}

	expiresAt := time.Now().Add(s.sessionTTL)
	if _, err := s.pool.Exec(ctx, `
		INSERT INTO user_sessions (token_hash, user_id, mfa_verified, ip_address, user_agent, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6)
	`, tokenHash, u.ID, mfaVerified, ip, truncate(userAgent, 256), expiresAt); err != nil {
		return "", nil, err
	}

	s.limiter.Reset(rateKey)
	if usedRecoveryCode {
		s.RecordAudit(ctx, "mfa_recovery_code_used", &u.ID, u.Username, ip, map[string]any{
			"remaining_codes": s.CountRemainingRecoveryCodes(ctx, u.ID),
		})
	}
	s.RecordAudit(ctx, "login_ok", &u.ID, u.Username, ip, map[string]any{
		"mfa_verified":       mfaVerified,
		"used_recovery_code": usedRecoveryCode,
	})
	return rawToken, &u, nil
}

func (s *Service) ValidateSession(ctx context.Context, rawToken string) (*User, error) {
	if strings.TrimSpace(rawToken) == "" {
		return nil, nil
	}
	tokenHash := HashSessionToken(rawToken)

	var (
		u          User
		lastSeenAt time.Time
	)
	err := s.pool.QueryRow(ctx, `
		SELECT u.id, u.username, u.display_name, u.is_superadmin, u.totp_enabled, u.disabled, u.created_at, s.mfa_verified, s.last_seen_at
		FROM user_sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = $1 AND s.expires_at > NOW()
	`, tokenHash).Scan(
		&u.ID, &u.Username, &u.DisplayName, &u.IsSuperadmin, &u.TOTPEnabled, &u.Disabled, &u.CreatedAt, &u.MFAVerified, &lastSeenAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if u.Disabled {
		return nil, nil
	}

	// Throttled touch of last_seen_at for accurate active-device display
	if time.Since(lastSeenAt) > 5*time.Minute {
		_, _ = s.pool.Exec(ctx, `UPDATE user_sessions SET last_seen_at = NOW() WHERE token_hash = $1`, tokenHash)
	}

	perms, err := s.loadPermissions(ctx, u.ID)
	if err != nil {
		return nil, err
	}
	u.Permissions = perms
	return &u, nil
}

func (s *Service) Logout(ctx context.Context, rawToken, ip string, u *User) error {
	if rawToken == "" {
		return nil
	}
	tokenHash := HashSessionToken(rawToken)
	_, err := s.pool.Exec(ctx, `DELETE FROM user_sessions WHERE token_hash = $1`, tokenHash)
	if u != nil {
		s.RecordAudit(ctx, "logout", &u.ID, u.Username, ip, nil)
	}
	return err
}

func (s *Service) ChangeOwnPassword(ctx context.Context, userID uuid.UUID, currentPassword, newPassword, ip string) error {
	if len(newPassword) < 8 {
		return fmt.Errorf("%w: password must be at least 8 characters", ErrBadInput)
	}
	var username, existingHash string
	if err := s.pool.QueryRow(ctx, `SELECT username, password_hash FROM users WHERE id = $1`, userID).Scan(&username, &existingHash); err != nil {
		return ErrNotFound
	}
	if !VerifyPassword(currentPassword, existingHash) {
		return ErrInvalidCredentials
	}
	newHash, err := HashPassword(newPassword)
	if err != nil {
		return err
	}
	if _, err := s.pool.Exec(ctx, `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, newHash, userID); err != nil {
		return err
	}
	s.RecordAudit(ctx, "password_changed", &userID, username, ip, nil)
	return nil
}

// BeginTOTPSetup generates and stores an encrypted pending TOTP secret (totp_enabled stays false until verified).
func (s *Service) BeginTOTPSetup(ctx context.Context, user *User) (secret string, otpauthURI string, err error) {
	secret, err = GenerateTOTPSecret()
	if err != nil {
		return "", "", err
	}
	enc, err := EncryptSecret(s.encKey, secret)
	if err != nil {
		return "", "", err
	}
	if _, err := s.pool.Exec(ctx, `
		UPDATE users SET totp_secret_enc = $1, updated_at = NOW() WHERE id = $2
	`, enc, user.ID); err != nil {
		return "", "", err
	}
	issuer := s.totpIssuer
	if issuer == "" {
		issuer = "Personal Server"
	}
	return secret, BuildTOTPURI(issuer, user.Username, secret), nil
}

// ConfirmTOTPSetup validates the first 6-digit code, activates TOTP, generates 8 recovery backup codes, and marks the current session mfa_verified.
func (s *Service) ConfirmTOTPSetup(ctx context.Context, user *User, rawToken, code, ip string) ([]string, error) {
	var enc []byte
	if err := s.pool.QueryRow(ctx, `SELECT totp_secret_enc FROM users WHERE id = $1`, user.ID).Scan(&enc); err != nil {
		return nil, ErrNotFound
	}
	if len(enc) == 0 {
		return nil, fmt.Errorf("%w: start 2fa setup first", ErrBadInput)
	}
	secret, err := DecryptSecret(s.encKey, enc)
	if err != nil || !VerifyTOTP(secret, code, time.Now()) {
		s.RecordAudit(ctx, "mfa_setup_fail", &user.ID, user.Username, ip, nil)
		return nil, ErrInvalidTOTP
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `UPDATE users SET totp_enabled = TRUE, updated_at = NOW() WHERE id = $1`, user.ID); err != nil {
		return nil, err
	}
	recoveryCodes, err := s.replaceRecoveryCodesTx(ctx, tx, user.ID)
	if err != nil {
		return nil, err
	}
	if rawToken != "" {
		if _, err := tx.Exec(ctx, `UPDATE user_sessions SET mfa_verified = TRUE WHERE token_hash = $1`, HashSessionToken(rawToken)); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.RecordAudit(ctx, "mfa_enabled", &user.ID, user.Username, ip, nil)
	return recoveryCodes, nil
}

func (s *Service) DisableTOTP(ctx context.Context, user *User, password, code, ip string) error {
	var hash string
	var enc []byte
	var enabled bool
	if err := s.pool.QueryRow(ctx, `
		SELECT password_hash, totp_secret_enc, totp_enabled FROM users WHERE id = $1
	`, user.ID).Scan(&hash, &enc, &enabled); err != nil {
		return ErrNotFound
	}
	if !VerifyPassword(password, hash) {
		return ErrInvalidCredentials
	}
	if enabled {
		secret, err := DecryptSecret(s.encKey, enc)
		totpOK := err == nil && VerifyTOTP(secret, code, time.Now())
		if !totpOK {
			recOK, recErr := s.consumeRecoveryCode(ctx, user.ID, code)
			if recErr != nil || !recOK {
				return ErrInvalidTOTP
			}
		}
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `
		UPDATE users SET totp_enabled = FALSE, totp_secret_enc = NULL, updated_at = NOW() WHERE id = $1
	`, user.ID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM user_recovery_codes WHERE user_id = $1`, user.ID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.RecordAudit(ctx, "mfa_disabled", &user.ID, user.Username, ip, nil)
	return nil
}

func (s *Service) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, username, display_name, is_superadmin, totp_enabled, disabled, created_at
		FROM users
		ORDER BY created_at ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var users []User
	for rows.Next() {
		var u User
		if err := rows.Scan(&u.ID, &u.Username, &u.DisplayName, &u.IsSuperadmin, &u.TOTPEnabled, &u.Disabled, &u.CreatedAt); err != nil {
			return nil, err
		}
		perms, err := s.loadPermissions(ctx, u.ID)
		if err != nil {
			return nil, err
		}
		u.Permissions = perms
		users = append(users, u)
	}
	return users, rows.Err()
}

type CreateUserInput struct {
	Username     string              `json:"username"`
	DisplayName  string              `json:"display_name"`
	Password     string              `json:"password"`
	IsSuperadmin bool                `json:"is_superadmin"`
	Permissions  map[string][]string `json:"permissions"`
}

func (s *Service) CreateUser(ctx context.Context, actor *User, in CreateUserInput, ip string) (*User, error) {
	username := strings.TrimSpace(in.Username)
	if len(username) < 2 || len(username) > 48 {
		return nil, fmt.Errorf("%w: username must be 2-48 characters", ErrBadInput)
	}
	if len(in.Password) < 8 {
		return nil, fmt.Errorf("%w: password must be at least 8 characters", ErrBadInput)
	}
	if in.IsSuperadmin && !actor.IsSuperadmin {
		return nil, ErrForbidden
	}

	var exists bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE LOWER(username) = LOWER($1))`, username).Scan(&exists); err != nil {
		return nil, err
	}
	if exists {
		return nil, ErrConflict
	}

	hash, err := HashPassword(in.Password)
	if err != nil {
		return nil, err
	}

	id := uuid.New()
	displayName := strings.TrimSpace(in.DisplayName)
	if displayName == "" {
		displayName = username
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var createdAt time.Time
	if err := tx.QueryRow(ctx, `
		INSERT INTO users (id, username, display_name, password_hash, is_superadmin)
		VALUES ($1, $2, $3, $4, $5)
		RETURNING created_at
	`, id, username, displayName, hash, in.IsSuperadmin).Scan(&createdAt); err != nil {
		return nil, err
	}

	if err := replacePermissionsTx(ctx, tx, id, in.Permissions); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	perms, _ := s.loadPermissions(ctx, id)
	s.RecordAudit(ctx, "user_created", &actor.ID, actor.Username, ip, map[string]any{
		"target_user": username,
		"superadmin":  in.IsSuperadmin,
		"permissions": perms,
	})

	return &User{
		ID:           id,
		Username:     username,
		DisplayName:  displayName,
		IsSuperadmin: in.IsSuperadmin,
		Permissions:  perms,
		CreatedAt:    createdAt,
	}, nil
}

type UpdateUserPermissionsInput struct {
	DisplayName  *string             `json:"display_name"`
	Disabled     *bool               `json:"disabled"`
	IsSuperadmin *bool               `json:"is_superadmin"`
	Permissions  map[string][]string `json:"permissions"`
	NewPassword  *string             `json:"new_password"`
}

func (s *Service) UpdateUser(ctx context.Context, actor *User, targetID uuid.UUID, in UpdateUserPermissionsInput, ip string) (*User, error) {
	if in.IsSuperadmin != nil && !actor.IsSuperadmin {
		return nil, ErrForbidden
	}

	// Prevent disabling or demoting the last superadmin
	if (in.Disabled != nil && *in.Disabled) || (in.IsSuperadmin != nil && !*in.IsSuperadmin) {
		var targetIsSuper bool
		if err := s.pool.QueryRow(ctx, `SELECT is_superadmin FROM users WHERE id = $1`, targetID).Scan(&targetIsSuper); err != nil {
			return nil, ErrNotFound
		}
		if targetIsSuper {
			var superCount int
			if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE is_superadmin = TRUE AND disabled = FALSE`).Scan(&superCount); err != nil {
				return nil, err
			}
			if superCount <= 1 {
				return nil, fmt.Errorf("%w: cannot disable or demote the last active superadmin", ErrBadInput)
			}
		}
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	if in.DisplayName != nil {
		if _, err := tx.Exec(ctx, `UPDATE users SET display_name = $1, updated_at = NOW() WHERE id = $2`, strings.TrimSpace(*in.DisplayName), targetID); err != nil {
			return nil, err
		}
	}
	if in.Disabled != nil {
		if _, err := tx.Exec(ctx, `UPDATE users SET disabled = $1, updated_at = NOW() WHERE id = $2`, *in.Disabled, targetID); err != nil {
			return nil, err
		}
		if *in.Disabled {
			_, _ = tx.Exec(ctx, `DELETE FROM user_sessions WHERE user_id = $1`, targetID)
		}
	}
	if in.IsSuperadmin != nil {
		if _, err := tx.Exec(ctx, `UPDATE users SET is_superadmin = $1, updated_at = NOW() WHERE id = $2`, *in.IsSuperadmin, targetID); err != nil {
			return nil, err
		}
	}
	if in.NewPassword != nil && *in.NewPassword != "" {
		if len(*in.NewPassword) < 8 {
			return nil, fmt.Errorf("%w: password must be at least 8 characters", ErrBadInput)
		}
		hash, err := HashPassword(*in.NewPassword)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, hash, targetID); err != nil {
			return nil, err
		}
	}
	if in.Permissions != nil {
		if err := replacePermissionsTx(ctx, tx, targetID, in.Permissions); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	var u User
	if err := s.pool.QueryRow(ctx, `
		SELECT id, username, display_name, is_superadmin, totp_enabled, disabled, created_at
		FROM users WHERE id = $1
	`, targetID).Scan(&u.ID, &u.Username, &u.DisplayName, &u.IsSuperadmin, &u.TOTPEnabled, &u.Disabled, &u.CreatedAt); err != nil {
		return nil, ErrNotFound
	}
	u.Permissions, _ = s.loadPermissions(ctx, u.ID)

	s.RecordAudit(ctx, "user_updated", &actor.ID, actor.Username, ip, map[string]any{
		"target_user": u.Username,
		"permissions": u.Permissions,
		"disabled":    u.Disabled,
	})
	return &u, nil
}

func (s *Service) DeleteUser(ctx context.Context, actor *User, targetID uuid.UUID, ip string) error {
	if actor.ID == targetID {
		return fmt.Errorf("%w: cannot delete your own account", ErrBadInput)
	}
	var username string
	var isSuper bool
	if err := s.pool.QueryRow(ctx, `SELECT username, is_superadmin FROM users WHERE id = $1`, targetID).Scan(&username, &isSuper); err != nil {
		return ErrNotFound
	}
	if isSuper {
		if !actor.IsSuperadmin {
			return ErrForbidden
		}
		var count int
		_ = s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE is_superadmin = TRUE AND disabled = FALSE`).Scan(&count)
		if count <= 1 {
			return fmt.Errorf("%w: cannot delete the last superadmin", ErrBadInput)
		}
	}

	if _, err := s.pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, targetID); err != nil {
		return err
	}
	s.RecordAudit(ctx, "user_deleted", &actor.ID, actor.Username, ip, map[string]any{"target_user": username})
	return nil
}

func (s *Service) ListRecentAudit(ctx context.Context, limit int) ([]AuditEntry, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.pool.Query(ctx, `
		SELECT id, event_type, user_id, username, ip_address, details, created_at
		FROM auth_audit_log
		ORDER BY created_at DESC
		LIMIT $1
	`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []AuditEntry
	for rows.Next() {
		var e AuditEntry
		if err := rows.Scan(&e.ID, &e.EventType, &e.UserID, &e.Username, &e.IPAddress, &e.Details, &e.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Service) RecordAudit(ctx context.Context, eventType string, userID *uuid.UUID, username, ip string, details map[string]any) {
	raw := []byte("{}")
	if details != nil {
		if b, err := json.Marshal(details); err == nil {
			raw = b
		}
	}
	_, err := s.pool.Exec(ctx, `
		INSERT INTO auth_audit_log (event_type, user_id, username, ip_address, details)
		VALUES ($1, $2, $3, $4, $5)
	`, eventType, userID, username, ip, raw)
	if err != nil {
		s.logger.Warn("failed to record audit log", "event", eventType, "err", err)
	}
}

func (s *Service) CleanupExpiredSessions(ctx context.Context) {
	_, _ = s.pool.Exec(ctx, `DELETE FROM user_sessions WHERE expires_at <= NOW()`)
}

func (s *Service) loadPermissions(ctx context.Context, userID uuid.UUID) (map[string][]string, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT app, permission FROM user_app_permissions WHERE user_id = $1
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	perms := make(map[string][]string)
	for rows.Next() {
		var app, perm string
		if err := rows.Scan(&app, &perm); err != nil {
			return nil, err
		}
		perms[app] = append(perms[app], perm)
	}
	for app := range perms {
		sort.Strings(perms[app])
	}
	return perms, rows.Err()
}

func replacePermissionsTx(ctx context.Context, tx pgx.Tx, userID uuid.UUID, perms map[string][]string) error {
	if _, err := tx.Exec(ctx, `DELETE FROM user_app_permissions WHERE user_id = $1`, userID); err != nil {
		return err
	}
	for app, list := range perms {
		cleanApp := strings.ToLower(strings.TrimSpace(app))
		if !IsValidAppSlug(cleanApp) {
			continue
		}
		for _, perm := range list {
			cleanPerm := strings.ToLower(strings.TrimSpace(perm))
			if cleanPerm == "" {
				continue
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO user_app_permissions (user_id, app, permission)
				VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
			`, userID, cleanApp, cleanPerm); err != nil {
				return err
			}
		}
	}
	return nil
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max]
}
