package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadFromSecretFiles(t *testing.T) {
	dir := t.TempDir()
	write := func(name, val string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(val+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}

	t.Setenv("APP_ENV", "production")
	t.Setenv("MARKETS_DATABASE_URL", "")
	t.Setenv("MARKETS_ENCRYPTION_KEY_FILE", write("mkt_enc", strings.Repeat("ab", 32)))
	t.Setenv("MARKETS_DB_PASSWORD_FILE", write("markets_db_pw", "mkt-p@ss#2"))
	t.Setenv("ALPACA_API_KEY_FILE", write("alpaca_key", "PKTEST123"))
	t.Setenv("ALPACA_API_SECRET_FILE", write("alpaca_sec", "SECRET456"))
	t.Setenv("OANDA_API_TOKEN_FILE", write("oanda_tok", "OANDA-TOK-789"))
	t.Setenv("OANDA_ACCOUNT_ID_FILE", write("oanda_acct", "101-001-123456-001"))

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() failed: %v", err)
	}
	if len(cfg.MarketsEncryptionKey) != 32 {
		t.Fatalf("expected 32-byte MarketsEncryptionKey, got %d", len(cfg.MarketsEncryptionKey))
	}
	if cfg.AlpacaAPIKey != "PKTEST123" || cfg.AlpacaAPISecret != "SECRET456" {
		t.Fatalf("unexpected alpaca creds: %q / %q", cfg.AlpacaAPIKey, cfg.AlpacaAPISecret)
	}
	if cfg.OandaAPIToken != "OANDA-TOK-789" || cfg.OandaAccountID != "101-001-123456-001" {
		t.Fatalf("unexpected oanda creds: %q / %q", cfg.OandaAPIToken, cfg.OandaAccountID)
	}
	if !strings.Contains(cfg.MarketsDatabaseURL, "mkt-p%40ss%232@postgres:5432/market_telemetry") {
		t.Fatalf("unexpected MarketsDatabaseURL: %q", cfg.MarketsDatabaseURL)
	}
}

func TestProductionRejectsPlaceholderSecrets(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	t.Setenv("MARKETS_DB_PASSWORD", "markets_dev_password_change_me")
	if _, err := Load(); err == nil {
		t.Fatalf("expected error in production with placeholder DB password")
	}
}
