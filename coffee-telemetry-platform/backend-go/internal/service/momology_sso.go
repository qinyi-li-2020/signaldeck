package service

import (
	"context"
	"errors"
	"time"

	"coffee-telemetry-platform/backend-go/internal/db"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SetAuthPool attaches the optional shared momology_auth database pool for unified .momology.xyz SSO.
func (s *BrewService) SetAuthPool(pool *pgxpool.Pool) {
	s.authPool = pool
}

// ValidateMomologySession validates a shared `momology_session` cookie directly against momology_auth
// and maps per-subdomain RBAC permissions (`coffee:admin`, `coffee:editor`, `coffee:viewer`) to Coffee roles.
func (s *BrewService) ValidateMomologySession(ctx context.Context, rawToken string) (db.PublicUser, bool) {
	if s.authPool == nil || rawToken == "" {
		return db.PublicUser{}, false
	}
	tokenHash := hashSessionToken(rawToken)

	var (
		id           uuid.UUID
		username     string
		displayName  string
		isSuperadmin bool
		disabled     bool
		createdAt    time.Time
		updatedAt    time.Time
		lastSeenAt   time.Time
	)
	err := s.authPool.QueryRow(ctx, `
		SELECT u.id, u.username, u.display_name, u.is_superadmin, u.disabled, u.created_at, u.updated_at, s.last_seen_at
		FROM user_sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = $1 AND s.expires_at > NOW()
	`, tokenHash).Scan(
		&id, &username, &displayName, &isSuperadmin, &disabled, &createdAt, &updatedAt, &lastSeenAt,
	)
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			s.logger.Warn("momology_auth session lookup failed", "error", err)
		}
		return db.PublicUser{}, false
	}
	if disabled {
		return db.PublicUser{}, false
	}

	if time.Since(lastSeenAt) > 5*time.Minute {
		_, _ = s.authPool.Exec(ctx, `UPDATE user_sessions SET last_seen_at = NOW() WHERE token_hash = $1`, tokenHash)
	}

	role := "viewer"
	if isSuperadmin {
		role = "admin"
	} else {
		rows, err := s.authPool.Query(ctx, `
			SELECT permission FROM user_app_permissions WHERE user_id = $1 AND app = 'coffee'
		`, id)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var perm string
				if err := rows.Scan(&perm); err == nil {
					if perm == "admin" {
						role = "admin"
						break
					}
					if perm == "editor" && role != "admin" {
						role = "editor"
					}
				}
			}
		}
	}

	return db.PublicUser{
		ID:          id,
		Username:    username,
		DisplayName: displayName,
		Role:        role,
		CreatedAt:   createdAt,
		UpdatedAt:   updatedAt,
	}, true
}
