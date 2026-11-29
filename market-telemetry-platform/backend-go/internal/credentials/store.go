package credentials

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	ProviderAlpaca = "alpaca"
	ProviderOanda  = "oanda"

	SourceWebUI = "web_ui"
	SourceEnv   = "env"
	SourceNone  = "none"
)

type AlpacaCreds struct {
	APIKey    string `json:"api_key"`
	APISecret string `json:"api_secret"`
	DataFeed  string `json:"data_feed"` // "iex" or "sip"
}

func (c AlpacaCreds) Configured() bool {
	return strings.TrimSpace(c.APIKey) != "" && strings.TrimSpace(c.APISecret) != ""
}

type OandaCreds struct {
	APIToken  string `json:"api_token"`
	AccountID string `json:"account_id"`
	Env       string `json:"env"` // "practice" or "live"
}

func (c OandaCreds) Configured() bool {
	return strings.TrimSpace(c.APIToken) != "" && strings.TrimSpace(c.AccountID) != ""
}

type ResolvedMeta struct {
	Source    string     `json:"source"`
	UpdatedBy string     `json:"updated_by,omitempty"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

type Store struct {
	pool      *pgxpool.Pool
	encKey    []byte
	envAlpaca AlpacaCreds
	envOanda  OandaCreds
}

func NewStore(pool *pgxpool.Pool, encKey []byte, envAlpaca AlpacaCreds, envOanda OandaCreds) *Store {
	if envAlpaca.DataFeed != "sip" {
		envAlpaca.DataFeed = "iex"
	}
	if envOanda.Env != "live" {
		envOanda.Env = "practice"
	}
	return &Store{
		pool:      pool,
		encKey:    encKey,
		envAlpaca: envAlpaca,
		envOanda:  envOanda,
	}
}

// MaskSecret returns a safe preview string (never revealing full API keys or tokens).
func MaskSecret(s string) string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return ""
	}
	if len(trimmed) <= 8 {
		return "••••••••"
	}
	return trimmed[:4] + "••••••" + trimmed[len(trimmed)-3:]
}

func encryptJSON(key []byte, v any) ([]byte, error) {
	if len(key) != 32 {
		return nil, errors.New("encryption key must be 32 bytes")
	}
	plain, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, plain, nil), nil
}

func decryptJSON(key []byte, blob []byte, out any) error {
	if len(key) != 32 {
		return errors.New("encryption key must be 32 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	ns := gcm.NonceSize()
	if len(blob) <= ns {
		return errors.New("encrypted credential payload is corrupted")
	}
	plain, err := gcm.Open(nil, blob[:ns], blob[ns:], nil)
	if err != nil {
		return err
	}
	return json.Unmarshal(plain, out)
}

func (s *Store) loadRow(ctx context.Context, provider string, dst any) (bool, string, *time.Time, error) {
	var enc []byte
	var updatedBy string
	var updatedAt time.Time
	err := s.pool.QueryRow(ctx, `
		SELECT config_enc, updated_by, updated_at
		FROM provider_credentials
		WHERE provider = $1
	`, provider).Scan(&enc, &updatedBy, &updatedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, "", nil, nil
		}
		return false, "", nil, err
	}
	if err := decryptJSON(s.encKey, enc, dst); err != nil {
		return false, "", nil, fmt.Errorf("decrypt %s credentials: %w", provider, err)
	}
	return true, updatedBy, &updatedAt, nil
}

func (s *Store) saveRow(ctx context.Context, provider string, payload any, updatedBy string) error {
	enc, err := encryptJSON(s.encKey, payload)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `
		INSERT INTO provider_credentials (provider, config_enc, updated_by, updated_at)
		VALUES ($1, $2, $3, NOW())
		ON CONFLICT (provider) DO UPDATE
		SET config_enc = EXCLUDED.config_enc,
		    updated_by = EXCLUDED.updated_by,
		    updated_at = NOW()
	`, provider, enc, strings.TrimSpace(updatedBy))
	return err
}

func (s *Store) ResolveAlpaca(ctx context.Context) (AlpacaCreds, ResolvedMeta, error) {
	var stored AlpacaCreds
	found, by, at, err := s.loadRow(ctx, ProviderAlpaca, &stored)
	if err != nil {
		return s.envAlpaca, ResolvedMeta{Source: SourceEnv}, err
	}
	if found && stored.Configured() {
		if stored.DataFeed != "sip" {
			stored.DataFeed = "iex"
		}
		return stored, ResolvedMeta{Source: SourceWebUI, UpdatedBy: by, UpdatedAt: at}, nil
	}
	if s.envAlpaca.Configured() {
		return s.envAlpaca, ResolvedMeta{Source: SourceEnv}, nil
	}
	return AlpacaCreds{DataFeed: s.envAlpaca.DataFeed}, ResolvedMeta{Source: SourceNone}, nil
}

func (s *Store) ResolveOanda(ctx context.Context) (OandaCreds, ResolvedMeta, error) {
	var stored OandaCreds
	found, by, at, err := s.loadRow(ctx, ProviderOanda, &stored)
	if err != nil {
		return s.envOanda, ResolvedMeta{Source: SourceEnv}, err
	}
	if found && stored.Configured() {
		if stored.Env != "live" {
			stored.Env = "practice"
		}
		return stored, ResolvedMeta{Source: SourceWebUI, UpdatedBy: by, UpdatedAt: at}, nil
	}
	if s.envOanda.Configured() {
		return s.envOanda, ResolvedMeta{Source: SourceEnv}, nil
	}
	return OandaCreds{Env: s.envOanda.Env}, ResolvedMeta{Source: SourceNone}, nil
}

func (s *Store) SaveAlpaca(ctx context.Context, in AlpacaCreds, updatedBy string) (AlpacaCreds, error) {
	existing, _, _ := s.ResolveAlpaca(ctx)
	key := strings.TrimSpace(in.APIKey)
	secret := strings.TrimSpace(in.APISecret)
	if key == "" {
		key = existing.APIKey
	}
	if secret == "" {
		secret = existing.APISecret
	}
	if key == "" || secret == "" {
		return AlpacaCreds{}, errors.New("both api_key and api_secret are required")
	}
	feedName := strings.ToLower(strings.TrimSpace(in.DataFeed))
	if feedName != "sip" {
		feedName = "iex"
	}
	clean := AlpacaCreds{
		APIKey:    key,
		APISecret: secret,
		DataFeed:  feedName,
	}
	if err := s.saveRow(ctx, ProviderAlpaca, clean, updatedBy); err != nil {
		return AlpacaCreds{}, err
	}
	return clean, nil
}

func (s *Store) SaveOanda(ctx context.Context, in OandaCreds, updatedBy string) (OandaCreds, error) {
	existing, _, _ := s.ResolveOanda(ctx)
	token := strings.TrimSpace(in.APIToken)
	accountID := strings.TrimSpace(in.AccountID)
	if token == "" {
		token = existing.APIToken
	}
	if accountID == "" {
		accountID = existing.AccountID
	}
	if token == "" || accountID == "" {
		return OandaCreds{}, errors.New("both api_token and account_id are required")
	}
	envName := strings.ToLower(strings.TrimSpace(in.Env))
	if envName != "live" {
		envName = "practice"
	}
	clean := OandaCreds{
		APIToken:  token,
		AccountID: accountID,
		Env:       envName,
	}
	if err := s.saveRow(ctx, ProviderOanda, clean, updatedBy); err != nil {
		return OandaCreds{}, err
	}
	return clean, nil
}

func (s *Store) Delete(ctx context.Context, provider string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM provider_credentials WHERE provider = $1`, strings.ToLower(strings.TrimSpace(provider)))
	return err
}
