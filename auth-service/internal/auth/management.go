package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const recoveryAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

var (
	ErrInviteInvalid = errors.New("invite link is invalid, expired, or already used")
)

type SessionInfo struct {
	ID          uuid.UUID `json:"id"`
	IPAddress   string    `json:"ip_address"`
	UserAgent   string    `json:"user_agent"`
	MFAVerified bool      `json:"mfa_verified"`
	CreatedAt   time.Time `json:"created_at"`
	LastSeenAt  time.Time `json:"last_seen_at"`
	ExpiresAt   time.Time `json:"expires_at"`
	IsCurrent   bool      `json:"is_current"`
}

type InviteInfo struct {
	ID                uuid.UUID           `json:"id"`
	Note              string              `json:"note"`
	SuggestedUsername string              `json:"suggested_username"`
	Permissions       map[string][]string `json:"permissions"`
	IsSuperadmin      bool                `json:"is_superadmin"`
	CreatedByUsername string              `json:"created_by_username"`
	ExpiresAt         time.Time           `json:"expires_at"`
	UsedAt            *time.Time          `json:"used_at,omitempty"`
	RevokedAt         *time.Time          `json:"revoked_at,omitempty"`
	CreatedAt         time.Time           `json:"created_at"`
	Status            string              `json:"status"` // active, used, revoked, expired
}

type CreateInviteInput struct {
	Note              string              `json:"note"`
	SuggestedUsername string              `json:"suggested_username"`
	Permissions       map[string][]string `json:"permissions"`
	IsSuperadmin      bool                `json:"is_superadmin"`
	ExpiresInHours    int                 `json:"expires_in_hours"`
}

type AcceptInviteInput struct {
	Token       string `json:"token"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	Password    string `json:"password"`
}

// GenerateRecoveryCodes generates human-friendly one-time backup codes (XXXX-XXXX).
func GenerateRecoveryCodes(count int) ([]string, error) {
	if count <= 0 {
		count = 8
	}
	codes := make([]string, 0, count)
	buf := make([]byte, 8)
	for i := 0; i < count; i++ {
		if _, err := rand.Read(buf); err != nil {
			return nil, fmt.Errorf("generate recovery code: %w", err)
		}
		var sb strings.Builder
		for j := 0; j < 8; j++ {
			if j == 4 {
				sb.WriteByte('-')
			}
			sb.WriteByte(recoveryAlphabet[int(buf[j])%len(recoveryAlphabet)])
		}
		codes = append(codes, sb.String())
	}
	return codes, nil
}

func NormalizeRecoveryCode(code string) string {
	cleaned := strings.ToUpper(strings.TrimSpace(code))
	cleaned = strings.ReplaceAll(cleaned, "-", "")
	cleaned = strings.ReplaceAll(cleaned, " ", "")
	return cleaned
}

func HashRecoveryCode(encKey []byte, userID uuid.UUID, code string) string {
	norm := NormalizeRecoveryCode(code)
	mac := hmac.New(sha256.New, encKey)
	mac.Write([]byte("momology-recovery:"))
	mac.Write([]byte(userID.String()))
	mac.Write([]byte(":"))
	mac.Write([]byte(norm))
	return hex.EncodeToString(mac.Sum(nil))
}

func (s *Service) replaceRecoveryCodesTx(ctx context.Context, tx pgx.Tx, userID uuid.UUID) ([]string, error) {
	codes, err := GenerateRecoveryCodes(8)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM user_recovery_codes WHERE user_id = $1`, userID); err != nil {
		return nil, err
	}
	for _, c := range codes {
		h := HashRecoveryCode(s.encKey, userID, c)
		if _, err := tx.Exec(ctx, `
			INSERT INTO user_recovery_codes (id, user_id, code_hash)
			VALUES ($1, $2, $3)
		`, uuid.New(), userID, h); err != nil {
			return nil, err
		}
	}
	return codes, nil
}

func (s *Service) consumeRecoveryCode(ctx context.Context, userID uuid.UUID, rawCode string) (bool, error) {
	norm := NormalizeRecoveryCode(rawCode)
	if len(norm) != 8 {
		return false, nil
	}
	h := HashRecoveryCode(s.encKey, userID, norm)
	tag, err := s.pool.Exec(ctx, `
		UPDATE user_recovery_codes
		SET used_at = NOW()
		WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
	`, userID, h)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (s *Service) CountRemainingRecoveryCodes(ctx context.Context, userID uuid.UUID) int {
	var count int
	_ = s.pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM user_recovery_codes WHERE user_id = $1 AND used_at IS NULL
	`, userID).Scan(&count)
	return count
}

func (s *Service) RegenerateRecoveryCodes(ctx context.Context, user *User, password, ip string) ([]string, error) {
	var hash string
	var totpEnabled bool
	if err := s.pool.QueryRow(ctx, `
		SELECT password_hash, totp_enabled FROM users WHERE id = $1
	`, user.ID).Scan(&hash, &totpEnabled); err != nil {
		return nil, ErrNotFound
	}
	if !VerifyPassword(password, hash) {
		return nil, ErrInvalidCredentials
	}
	if !totpEnabled {
		return nil, fmt.Errorf("%w: enable 2FA before generating recovery codes", ErrBadInput)
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	codes, err := s.replaceRecoveryCodesTx(ctx, tx, user.ID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.RecordAudit(ctx, "mfa_recovery_codes_regenerated", &user.ID, user.Username, ip, nil)
	return codes, nil
}

func (s *Service) UpdateOwnProfile(ctx context.Context, user *User, displayName, ip string) (*User, error) {
	name := strings.TrimSpace(displayName)
	if len(name) < 1 || len(name) > 64 {
		return nil, fmt.Errorf("%w: display name must be 1-64 characters", ErrBadInput)
	}
	if _, err := s.pool.Exec(ctx, `
		UPDATE users SET display_name = $1, updated_at = NOW() WHERE id = $2
	`, name, user.ID); err != nil {
		return nil, err
	}
	updated := *user
	updated.DisplayName = name
	s.RecordAudit(ctx, "profile_updated", &user.ID, user.Username, ip, map[string]any{"display_name": name})
	return &updated, nil
}

// --- Active Session & Device Management ---

func (s *Service) ListOwnSessions(ctx context.Context, userID uuid.UUID, currentRawToken string) ([]SessionInfo, error) {
	currentHash := ""
	if currentRawToken != "" {
		currentHash = HashSessionToken(currentRawToken)
	}
	rows, err := s.pool.Query(ctx, `
		SELECT id, token_hash, ip_address, user_agent, mfa_verified, created_at, last_seen_at, expires_at
		FROM user_sessions
		WHERE user_id = $1 AND expires_at > NOW()
		ORDER BY last_seen_at DESC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SessionInfo, 0)
	for rows.Next() {
		var (
			info      SessionInfo
			tokenHash string
		)
		if err := rows.Scan(
			&info.ID, &tokenHash, &info.IPAddress, &info.UserAgent,
			&info.MFAVerified, &info.CreatedAt, &info.LastSeenAt, &info.ExpiresAt,
		); err != nil {
			return nil, err
		}
		info.IsCurrent = currentHash != "" && tokenHash == currentHash
		out = append(out, info)
	}
	return out, rows.Err()
}

func (s *Service) RevokeOwnSession(ctx context.Context, user *User, sessionID uuid.UUID, ip string) error {
	tag, err := s.pool.Exec(ctx, `
		DELETE FROM user_sessions WHERE id = $1 AND user_id = $2
	`, sessionID, user.ID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	s.RecordAudit(ctx, "session_revoked", &user.ID, user.Username, ip, map[string]any{"session_id": sessionID.String()})
	return nil
}

func (s *Service) RevokeOtherSessions(ctx context.Context, user *User, currentRawToken, ip string) (int64, error) {
	currentHash := HashSessionToken(currentRawToken)
	tag, err := s.pool.Exec(ctx, `
		DELETE FROM user_sessions WHERE user_id = $1 AND token_hash <> $2
	`, user.ID, currentHash)
	if err != nil {
		return 0, err
	}
	n := tag.RowsAffected()
	s.RecordAudit(ctx, "sessions_revoked_others", &user.ID, user.Username, ip, map[string]any{"count": n})
	return n, nil
}

func (s *Service) AdminRevokeUserSessions(ctx context.Context, actor *User, targetID uuid.UUID, ip string) (int64, error) {
	var targetUsername string
	var targetIsSuper bool
	if err := s.pool.QueryRow(ctx, `SELECT username, is_superadmin FROM users WHERE id = $1`, targetID).Scan(&targetUsername, &targetIsSuper); err != nil {
		return 0, ErrNotFound
	}
	if targetIsSuper && !actor.IsSuperadmin {
		return 0, ErrForbidden
	}
	tag, err := s.pool.Exec(ctx, `DELETE FROM user_sessions WHERE user_id = $1`, targetID)
	if err != nil {
		return 0, err
	}
	n := tag.RowsAffected()
	s.RecordAudit(ctx, "admin_sessions_revoked", &actor.ID, actor.Username, ip, map[string]any{
		"target_user": targetUsername,
		"count":       n,
	})
	return n, nil
}

func (s *Service) AdminResetUserMFA(ctx context.Context, actor *User, targetID uuid.UUID, ip string) error {
	if !actor.IsSuperadmin {
		return ErrForbidden
	}
	var targetUsername string
	if err := s.pool.QueryRow(ctx, `SELECT username FROM users WHERE id = $1`, targetID).Scan(&targetUsername); err != nil {
		return ErrNotFound
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `
		UPDATE users SET totp_enabled = FALSE, totp_secret_enc = NULL, updated_at = NOW() WHERE id = $1
	`, targetID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM user_recovery_codes WHERE user_id = $1`, targetID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM user_sessions WHERE user_id = $1`, targetID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.RecordAudit(ctx, "admin_mfa_reset", &actor.ID, actor.Username, ip, map[string]any{"target_user": targetUsername})
	return nil
}

// --- One-Time Invite Links (Zero-SMTP Onboarding) ---

func deriveInviteStatus(usedAt, revokedAt *time.Time, expiresAt time.Time) string {
	if usedAt != nil {
		return "used"
	}
	if revokedAt != nil {
		return "revoked"
	}
	if time.Now().After(expiresAt) {
		return "expired"
	}
	return "active"
}

func (s *Service) CreateInvite(ctx context.Context, actor *User, in CreateInviteInput, ip string) (string, *InviteInfo, error) {
	if in.IsSuperadmin && !actor.IsSuperadmin {
		return "", nil, ErrForbidden
	}
	hours := in.ExpiresInHours
	if hours <= 0 {
		hours = 72
	}
	if hours > 24*30 {
		hours = 24 * 30
	}

	rawToken, tokenHash, err := GenerateSessionToken()
	if err != nil {
		return "", nil, err
	}

	cleanPerms := make(map[string][]string)
	for app, list := range in.Permissions {
		a := strings.ToLower(strings.TrimSpace(app))
		if !IsValidAppSlug(a) {
			continue
		}
		for _, p := range list {
			cp := strings.ToLower(strings.TrimSpace(p))
			if cp != "" {
				cleanPerms[a] = append(cleanPerms[a], cp)
			}
		}
	}
	permsJSON, err := json.Marshal(cleanPerms)
	if err != nil {
		return "", nil, err
	}

	id := uuid.New()
	note := truncate(strings.TrimSpace(in.Note), 160)
	suggested := truncate(strings.TrimSpace(in.SuggestedUsername), 48)
	expiresAt := time.Now().Add(time.Duration(hours) * time.Hour)

	var createdAt time.Time
	if err := s.pool.QueryRow(ctx, `
		INSERT INTO user_invites (
			id, token_hash, note, suggested_username, permissions, is_superadmin,
			created_by, created_by_username, expires_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		RETURNING created_at
	`, id, tokenHash, note, suggested, permsJSON, in.IsSuperadmin, actor.ID, actor.Username, expiresAt).Scan(&createdAt); err != nil {
		return "", nil, err
	}

	s.RecordAudit(ctx, "invite_created", &actor.ID, actor.Username, ip, map[string]any{
		"invite_id":   id.String(),
		"note":        note,
		"permissions": cleanPerms,
		"superadmin":  in.IsSuperadmin,
		"expires_at":  expiresAt,
	})

	return rawToken, &InviteInfo{
		ID:                id,
		Note:              note,
		SuggestedUsername: suggested,
		Permissions:       cleanPerms,
		IsSuperadmin:      in.IsSuperadmin,
		CreatedByUsername: actor.Username,
		ExpiresAt:         expiresAt,
		CreatedAt:         createdAt,
		Status:            "active",
	}, nil
}

func (s *Service) ListInvites(ctx context.Context) ([]InviteInfo, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, note, suggested_username, permissions, is_superadmin,
		       created_by_username, expires_at, used_at, revoked_at, created_at
		FROM user_invites
		ORDER BY created_at DESC
		LIMIT 60
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]InviteInfo, 0)
	for rows.Next() {
		var (
			info     InviteInfo
			permsRaw []byte
		)
		if err := rows.Scan(
			&info.ID, &info.Note, &info.SuggestedUsername, &permsRaw, &info.IsSuperadmin,
			&info.CreatedByUsername, &info.ExpiresAt, &info.UsedAt, &info.RevokedAt, &info.CreatedAt,
		); err != nil {
			return nil, err
		}
		info.Permissions = make(map[string][]string)
		_ = json.Unmarshal(permsRaw, &info.Permissions)
		info.Status = deriveInviteStatus(info.UsedAt, info.RevokedAt, info.ExpiresAt)
		out = append(out, info)
	}
	return out, rows.Err()
}

func (s *Service) RevokeInvite(ctx context.Context, actor *User, inviteID uuid.UUID, ip string) error {
	tag, err := s.pool.Exec(ctx, `
		UPDATE user_invites
		SET revoked_at = NOW()
		WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL
	`, inviteID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	s.RecordAudit(ctx, "invite_revoked", &actor.ID, actor.Username, ip, map[string]any{"invite_id": inviteID.String()})
	return nil
}

func (s *Service) PreviewInvite(ctx context.Context, rawToken string) (*InviteInfo, error) {
	if strings.TrimSpace(rawToken) == "" {
		return nil, ErrInviteInvalid
	}
	tokenHash := HashSessionToken(strings.TrimSpace(rawToken))
	var (
		info     InviteInfo
		permsRaw []byte
	)
	err := s.pool.QueryRow(ctx, `
		SELECT id, note, suggested_username, permissions, is_superadmin,
		       created_by_username, expires_at, used_at, revoked_at, created_at
		FROM user_invites
		WHERE token_hash = $1
	`, tokenHash).Scan(
		&info.ID, &info.Note, &info.SuggestedUsername, &permsRaw, &info.IsSuperadmin,
		&info.CreatedByUsername, &info.ExpiresAt, &info.UsedAt, &info.RevokedAt, &info.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrInviteInvalid
	}
	if err != nil {
		return nil, err
	}
	info.Permissions = make(map[string][]string)
	_ = json.Unmarshal(permsRaw, &info.Permissions)
	info.Status = deriveInviteStatus(info.UsedAt, info.RevokedAt, info.ExpiresAt)
	if info.Status != "active" {
		return nil, ErrInviteInvalid
	}
	return &info, nil
}

func (s *Service) AcceptInvite(ctx context.Context, in AcceptInviteInput, ip, userAgent string) (string, *User, error) {
	rateKey := "invite|" + ip
	if !s.limiter.Allow(rateKey) {
		return "", nil, ErrRateLimited
	}
	username := strings.TrimSpace(in.Username)
	if len(username) < 2 || len(username) > 48 || strings.ContainsAny(username, " \t\r\n") {
		return "", nil, fmt.Errorf("%w: username must be 2-48 characters with no spaces", ErrBadInput)
	}
	if len(in.Password) < 8 {
		return "", nil, fmt.Errorf("%w: password must be at least 8 characters", ErrBadInput)
	}
	tokenHash := HashSessionToken(strings.TrimSpace(in.Token))

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback(ctx)

	var (
		inviteID     uuid.UUID
		permsRaw     []byte
		isSuperadmin bool
		expiresAt    time.Time
		usedAt       *time.Time
		revokedAt    *time.Time
	)
	err = tx.QueryRow(ctx, `
		SELECT id, permissions, is_superadmin, expires_at, used_at, revoked_at
		FROM user_invites
		WHERE token_hash = $1
		FOR UPDATE
	`, tokenHash).Scan(&inviteID, &permsRaw, &isSuperadmin, &expiresAt, &usedAt, &revokedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, ErrInviteInvalid
	}
	if err != nil {
		return "", nil, err
	}
	if deriveInviteStatus(usedAt, revokedAt, expiresAt) != "active" {
		return "", nil, ErrInviteInvalid
	}

	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE LOWER(username) = LOWER($1))`, username).Scan(&exists); err != nil {
		return "", nil, err
	}
	if exists {
		return "", nil, ErrConflict
	}

	hash, err := HashPassword(in.Password)
	if err != nil {
		return "", nil, err
	}
	displayName := strings.TrimSpace(in.DisplayName)
	if displayName == "" {
		displayName = username
	}
	userID := uuid.New()
	var createdAt time.Time
	if err := tx.QueryRow(ctx, `
		INSERT INTO users (id, username, display_name, password_hash, is_superadmin)
		VALUES ($1, $2, $3, $4, $5)
		RETURNING created_at
	`, userID, username, displayName, hash, isSuperadmin).Scan(&createdAt); err != nil {
		return "", nil, err
	}

	perms := make(map[string][]string)
	_ = json.Unmarshal(permsRaw, &perms)
	if err := replacePermissionsTx(ctx, tx, userID, perms); err != nil {
		return "", nil, err
	}

	if _, err := tx.Exec(ctx, `
		UPDATE user_invites SET used_at = NOW(), used_by_user_id = $1 WHERE id = $2
	`, userID, inviteID); err != nil {
		return "", nil, err
	}

	rawSession, sessHash, err := GenerateSessionToken()
	if err != nil {
		return "", nil, err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO user_sessions (token_hash, user_id, mfa_verified, ip_address, user_agent, expires_at)
		VALUES ($1, $2, FALSE, $3, $4, $5)
	`, sessHash, userID, ip, truncate(userAgent, 256), time.Now().Add(s.sessionTTL)); err != nil {
		return "", nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return "", nil, err
	}

	loadedPerms, _ := s.loadPermissions(ctx, userID)
	s.limiter.Reset(rateKey)
	s.RecordAudit(ctx, "invite_accepted", &userID, username, ip, map[string]any{
		"invite_id":   inviteID.String(),
		"permissions": loadedPerms,
	})

	return rawSession, &User{
		ID:           userID,
		Username:     username,
		DisplayName:  displayName,
		IsSuperadmin: isSuperadmin,
		Permissions:  loadedPerms,
		CreatedAt:    createdAt,
	}, nil
}
