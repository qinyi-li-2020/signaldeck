package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"coffee-telemetry-platform/backend-go/internal/db"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"
)

var (
	ErrInvalidCredentials = errors.New("invalid username or password")
	ErrUnauthenticated    = errors.New("authentication required")
	ErrUserNotFound       = errors.New("user not found")
	ErrUserAlreadyExists  = errors.New("username already exists")
	ErrInvalidUserInput   = errors.New("invalid user input")
	ErrLastAdminProtected = errors.New("cannot remove or demote the last admin account")
	ErrCannotDeleteSelf   = errors.New("cannot delete your own account")
)

// Precomputed 60-char bcrypt hash used to equalize timing when a username does not exist.
var dummyBcryptHash = []byte("$2a$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW")

type CreateUserInput struct {
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	Password    string `json:"password"`
	Role        string `json:"role"`
}

type UpdateUserInput struct {
	DisplayName *string `json:"display_name"`
	Role        *string `json:"role"`
	Password    *string `json:"password"`
}

func hashSessionToken(rawToken string) string {
	sum := sha256.Sum256([]byte(rawToken))
	return hex.EncodeToString(sum[:])
}

func generateSessionToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate session token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func normalizeRole(role string) (string, error) {
	r := strings.ToLower(strings.TrimSpace(role))
	if r == "" {
		return "editor", nil
	}
	if r != "admin" && r != "editor" {
		return "", fmt.Errorf("%w: role must be admin or editor", ErrInvalidUserInput)
	}
	return r, nil
}

func validatePassword(password string) error {
	if len(password) < 6 {
		return fmt.Errorf("%w: password must be at least 6 characters", ErrInvalidUserInput)
	}
	if len(password) > 72 {
		return fmt.Errorf("%w: password must be at most 72 characters", ErrInvalidUserInput)
	}
	return nil
}

func validateUsername(username string) (string, error) {
	u := strings.TrimSpace(username)
	if len(u) < 2 || len(u) > 64 {
		return "", fmt.Errorf("%w: username must be 2 to 64 characters", ErrInvalidUserInput)
	}
	if strings.ContainsAny(u, " \t\r\n") {
		return "", fmt.Errorf("%w: username cannot contain whitespace", ErrInvalidUserInput)
	}
	return u, nil
}

// EnsureInitialAdmin seeds the first admin account from env config if the users table is empty.
func (s *BrewService) EnsureInitialAdmin(ctx context.Context) error {
	count, err := s.queries.CountUsers(ctx)
	if err != nil {
		return fmt.Errorf("count users: %w", err)
	}
	if count > 0 {
		return nil
	}

	username, err := validateUsername(s.cfg.AuthAdminUsername)
	if err != nil {
		username = "admin"
	}
	password := s.cfg.AuthAdminPassword
	if len(password) < 6 {
		password = "coffee_admin_change_me"
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost+2)
	if err != nil {
		return fmt.Errorf("hash initial admin password: %w", err)
	}

	_, err = s.queries.CreateUser(ctx, db.CreateUserParams{
		ID:           uuid.New(),
		Username:     username,
		DisplayName:  "Admin",
		PasswordHash: string(hash),
		Role:         "admin",
	})
	if err != nil {
		if isUniqueViolation(err) {
			return nil
		}
		return fmt.Errorf("create initial admin user: %w", err)
	}

	s.logger.Info("seeded initial admin user (change password after first login)", "username", username)
	return nil
}

func (s *BrewService) Authenticate(ctx context.Context, username, password string) (db.PublicUser, string, time.Time, error) {
	u := strings.TrimSpace(username)
	if u == "" || password == "" {
		return db.PublicUser{}, "", time.Time{}, ErrInvalidCredentials
	}

	user, err := s.queries.GetUserByUsername(ctx, u)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			_ = bcrypt.CompareHashAndPassword(dummyBcryptHash, []byte(password))
			return db.PublicUser{}, "", time.Time{}, ErrInvalidCredentials
		}
		return db.PublicUser{}, "", time.Time{}, fmt.Errorf("lookup user: %w", err)
	}

	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(password)); err != nil {
		return db.PublicUser{}, "", time.Time{}, ErrInvalidCredentials
	}

	rawToken, err := generateSessionToken()
	if err != nil {
		return db.PublicUser{}, "", time.Time{}, err
	}

	expiresAt := time.Now().UTC().Add(time.Duration(s.cfg.AuthSessionTTLDays) * 24 * time.Hour)
	if _, err := s.queries.CreateUserSession(ctx, db.CreateUserSessionParams{
		TokenHash: hashSessionToken(rawToken),
		UserID:    user.ID,
		ExpiresAt: expiresAt,
	}); err != nil {
		return db.PublicUser{}, "", time.Time{}, fmt.Errorf("create user session: %w", err)
	}

	// Best-effort cleanup of expired sessions
	_ = s.queries.DeleteExpiredUserSessions(ctx)

	return user.Public(), rawToken, expiresAt, nil
}

func (s *BrewService) ValidateSession(ctx context.Context, rawToken string) (db.PublicUser, error) {
	tok := strings.TrimSpace(rawToken)
	if tok == "" {
		return db.PublicUser{}, ErrUnauthenticated
	}
	user, err := s.queries.GetUserBySessionTokenHash(ctx, hashSessionToken(tok))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.PublicUser{}, ErrUnauthenticated
		}
		return db.PublicUser{}, fmt.Errorf("validate session: %w", err)
	}
	return user.Public(), nil
}

func (s *BrewService) Logout(ctx context.Context, rawToken string) error {
	tok := strings.TrimSpace(rawToken)
	if tok == "" {
		return nil
	}
	return s.queries.DeleteUserSession(ctx, hashSessionToken(tok))
}

func (s *BrewService) ChangeOwnPassword(ctx context.Context, userID uuid.UUID, currentPassword, newPassword string) error {
	if err := validatePassword(newPassword); err != nil {
		return err
	}
	user, err := s.queries.GetUserByID(ctx, userID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUserNotFound
		}
		return fmt.Errorf("load user for password change: %w", err)
	}
	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(currentPassword)); err != nil {
		return ErrInvalidCredentials
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost+2)
	if err != nil {
		return fmt.Errorf("hash new password: %w", err)
	}
	if _, err := s.queries.UpdateUserPasswordHash(ctx, db.UpdateUserPasswordHashParams{
		ID:           userID,
		PasswordHash: string(hash),
	}); err != nil {
		return fmt.Errorf("update password: %w", err)
	}
	return nil
}

func (s *BrewService) ListUsers(ctx context.Context) ([]db.PublicUser, error) {
	items, err := s.queries.ListUsers(ctx)
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}
	return items, nil
}

func (s *BrewService) CreateUser(ctx context.Context, in CreateUserInput) (db.PublicUser, error) {
	username, err := validateUsername(in.Username)
	if err != nil {
		return db.PublicUser{}, err
	}
	if err := validatePassword(in.Password); err != nil {
		return db.PublicUser{}, err
	}
	role, err := normalizeRole(in.Role)
	if err != nil {
		return db.PublicUser{}, err
	}
	displayName := strings.TrimSpace(in.DisplayName)
	if displayName == "" {
		displayName = username
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost+2)
	if err != nil {
		return db.PublicUser{}, fmt.Errorf("hash password: %w", err)
	}

	created, err := s.queries.CreateUser(ctx, db.CreateUserParams{
		ID:           uuid.New(),
		Username:     username,
		DisplayName:  displayName,
		PasswordHash: string(hash),
		Role:         role,
	})
	if err != nil {
		if isUniqueViolation(err) {
			return db.PublicUser{}, ErrUserAlreadyExists
		}
		return db.PublicUser{}, fmt.Errorf("create user: %w", err)
	}
	return created.Public(), nil
}

func (s *BrewService) UpdateUser(ctx context.Context, targetID uuid.UUID, in UpdateUserInput) (db.PublicUser, error) {
	existing, err := s.queries.GetUserByID(ctx, targetID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.PublicUser{}, ErrUserNotFound
		}
		return db.PublicUser{}, fmt.Errorf("load user: %w", err)
	}

	displayName := existing.DisplayName
	if in.DisplayName != nil {
		displayName = strings.TrimSpace(*in.DisplayName)
	}

	role := existing.Role
	if in.Role != nil {
		normalized, roleErr := normalizeRole(*in.Role)
		if roleErr != nil {
			return db.PublicUser{}, roleErr
		}
		role = normalized
	}

	if existing.Role == "admin" && role != "admin" {
		adminCount, cntErr := s.queries.CountAdmins(ctx)
		if cntErr != nil {
			return db.PublicUser{}, fmt.Errorf("count admins: %w", cntErr)
		}
		if adminCount <= 1 {
			return db.PublicUser{}, ErrLastAdminProtected
		}
	}

	var newHash string
	if in.Password != nil && *in.Password != "" {
		if err := validatePassword(*in.Password); err != nil {
			return db.PublicUser{}, err
		}
		h, hashErr := bcrypt.GenerateFromPassword([]byte(*in.Password), bcrypt.DefaultCost+2)
		if hashErr != nil {
			return db.PublicUser{}, fmt.Errorf("hash password: %w", hashErr)
		}
		newHash = string(h)
	}

	updated, err := s.queries.UpdateUserProfileAndRole(ctx, db.UpdateUserProfileAndRoleParams{
		ID:          targetID,
		DisplayName: displayName,
		Role:        role,
	})
	if err != nil {
		return db.PublicUser{}, fmt.Errorf("update user profile: %w", err)
	}

	if newHash != "" {
		updated, err = s.queries.UpdateUserPasswordHash(ctx, db.UpdateUserPasswordHashParams{
			ID:           targetID,
			PasswordHash: newHash,
		})
		if err != nil {
			return db.PublicUser{}, fmt.Errorf("reset user password: %w", err)
		}
		// Force re-login on password reset
		_ = s.queries.DeleteUserSessionsByUserID(ctx, targetID)
	}

	return updated.Public(), nil
}

func (s *BrewService) DeleteUser(ctx context.Context, actorID, targetID uuid.UUID) error {
	if actorID == targetID {
		return ErrCannotDeleteSelf
	}
	existing, err := s.queries.GetUserByID(ctx, targetID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUserNotFound
		}
		return fmt.Errorf("load user: %w", err)
	}
	if existing.Role == "admin" {
		adminCount, cntErr := s.queries.CountAdmins(ctx)
		if cntErr != nil {
			return fmt.Errorf("count admins: %w", cntErr)
		}
		if adminCount <= 1 {
			return ErrLastAdminProtected
		}
	}
	if _, err := s.queries.DeleteUser(ctx, targetID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUserNotFound
		}
		return fmt.Errorf("delete user: %w", err)
	}
	return nil
}
