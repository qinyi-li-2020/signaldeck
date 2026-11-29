package config

import (
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	devMarketsDBPassword    = "markets_dev_password_change_me"
	devMarketsEncryptionKey = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
)

type Config struct {
	Port string

	MarketsDatabaseURL   string
	MarketsEncryptionKey []byte

	// Delegated Auth Service (no auth DB credentials or TOTP keys in Markets!)
	AuthServiceURL       string
	RequireMFAForMarkets bool

	// Edge / WebSocket Security
	AllowedOrigins    []string
	MaxWSConnsPerIP   int
	CoalesceInterval  time.Duration
	TrustProxyHeaders bool

	// Upstream Feeds (Read-Only / Market-Data-Only)
	BinanceWSURL   string
	BinanceRESTURL string

	AlpacaAPIKey    string
	AlpacaAPISecret string
	AlpacaDataFeed  string
	AlpacaWSURL     string
	AlpacaRESTURL   string
	AlpacaTradeURL  string

	OandaAPIToken  string
	OandaAccountID string
	OandaEnv       string
	OandaRESTURL   string
	OandaStreamURL string
}

func Load() (Config, error) {
	appEnv := strings.ToLower(strings.TrimSpace(getEnv("APP_ENV", "development")))
	isProd := appEnv == "production" || appEnv == "prod" || getEnvBool("AUTH_COOKIE_SECURE", false)

	marketsDBURL, err := resolveDatabaseURL("MARKETS", "markets_app", devMarketsDBPassword, "market_telemetry", isProd)
	if err != nil {
		return Config{}, err
	}

	encKeyHex, err := getSecret("MARKETS_ENCRYPTION_KEY", devMarketsEncryptionKey)
	if err != nil {
		return Config{}, err
	}
	encKeyHex = strings.TrimSpace(encKeyHex)
	if encKeyHex == "" {
		encKeyHex = devMarketsEncryptionKey
	}
	encKey, err := hex.DecodeString(encKeyHex)
	if err != nil || len(encKey) != 32 {
		return Config{}, fmt.Errorf("MARKETS_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes)")
	}
	if isProd && strings.EqualFold(encKeyHex, devMarketsEncryptionKey) {
		return Config{}, fmt.Errorf("refusing to start in production with placeholder MARKETS_ENCRYPTION_KEY; generate a unique key via `openssl rand -hex 32` or `./scripts/setup.sh`")
	}

	alpacaKey, err := getSecret("ALPACA_API_KEY", "")
	if err != nil {
		return Config{}, err
	}
	alpacaSecret, err := getSecret("ALPACA_API_SECRET", "")
	if err != nil {
		return Config{}, err
	}
	oandaToken, err := getSecret("OANDA_API_TOKEN", "")
	if err != nil {
		return Config{}, err
	}
	oandaAccountID, err := getSecret("OANDA_ACCOUNT_ID", "")
	if err != nil {
		return Config{}, err
	}

	coalesceMs := getEnvInt("MARKETS_COALESCE_INTERVAL_MS", 75)
	if coalesceMs < 25 {
		coalesceMs = 25
	}
	if coalesceMs > 500 {
		coalesceMs = 500
	}

	maxConns := getEnvInt("MARKETS_MAX_WS_CONNS_PER_IP", 10)
	if maxConns < 1 {
		maxConns = 10
	}

	originsRaw := getEnv("MARKETS_ALLOWED_ORIGINS", "http://localhost:5174,http://localhost:8089,http://127.0.0.1:8089")
	var origins []string
	for _, part := range strings.Split(originsRaw, ",") {
		p := strings.TrimSpace(strings.TrimRight(part, "/"))
		if p != "" {
			origins = append(origins, p)
		}
	}

	feed := strings.ToLower(strings.TrimSpace(getEnv("ALPACA_DATA_FEED", "iex")))
	if feed != "iex" && feed != "sip" {
		feed = "iex"
	}
	defaultAlpacaWS := "wss://stream.data.alpaca.markets/v2/" + feed

	return Config{
		Port:                 getEnv("PORT", "8081"),
		MarketsDatabaseURL:   marketsDBURL,
		MarketsEncryptionKey: encKey,
		AuthServiceURL:       strings.TrimRight(getEnv("AUTH_SERVICE_URL", "http://auth-service:8082"), "/"),
		RequireMFAForMarkets: getEnvBool("AUTH_REQUIRE_MFA_FOR_MARKETS", false),
		AllowedOrigins:       origins,
		MaxWSConnsPerIP:      maxConns,
		CoalesceInterval:     time.Duration(coalesceMs) * time.Millisecond,
		TrustProxyHeaders:    getEnvBool("TRUST_PROXY_HEADERS", true),
		BinanceWSURL:         strings.TrimRight(getEnv("BINANCE_WS_URL", "wss://stream.binance.com:9443/stream"), "/"),
		BinanceRESTURL:       strings.TrimRight(getEnv("BINANCE_REST_URL", "https://api.binance.com"), "/"),
		AlpacaAPIKey:         strings.TrimSpace(alpacaKey),
		AlpacaAPISecret:      strings.TrimSpace(alpacaSecret),
		AlpacaDataFeed:       feed,
		AlpacaWSURL:          strings.TrimSpace(getEnv("ALPACA_WS_URL", defaultAlpacaWS)),
		AlpacaRESTURL:        strings.TrimRight(getEnv("ALPACA_REST_URL", "https://data.alpaca.markets"), "/"),
		AlpacaTradeURL:       strings.TrimRight(getEnv("ALPACA_TRADING_URL", "https://paper-api.alpaca.markets"), "/"),
		OandaAPIToken:        strings.TrimSpace(oandaToken),
		OandaAccountID:       strings.TrimSpace(oandaAccountID),
		OandaEnv:             strings.ToLower(strings.TrimSpace(getEnv("OANDA_ENV", "practice"))),
		OandaRESTURL:         strings.TrimRight(strings.TrimSpace(getEnv("OANDA_REST_URL", "")), "/"),
		OandaStreamURL:       strings.TrimRight(strings.TrimSpace(getEnv("OANDA_STREAM_URL", "")), "/"),
	}, nil
}

func (c Config) HasAlpacaCredentials() bool {
	return c.AlpacaAPIKey != "" && c.AlpacaAPISecret != ""
}

func (c Config) HasOandaCredentials() bool {
	return c.OandaAPIToken != "" && c.OandaAccountID != ""
}

func resolveDatabaseURL(prefix, defaultUser, defaultPass, defaultDB string, isProd bool) (string, error) {
	if explicit, err := getSecret(prefix+"_DATABASE_URL", ""); err != nil {
		return "", err
	} else if strings.TrimSpace(explicit) != "" {
		return strings.TrimSpace(explicit), nil
	}

	host := getEnv(prefix+"_DB_HOST", "postgres")
	port := getEnv(prefix+"_DB_PORT", "5432")
	user := getEnv(prefix+"_DB_USER", defaultUser)
	dbName := getEnv(prefix+"_DB_NAME", defaultDB)
	pass, err := getSecret(prefix+"_DB_PASSWORD", defaultPass)
	if err != nil {
		return "", err
	}
	if isProd && (strings.TrimSpace(pass) == "" || pass == defaultPass || strings.Contains(pass, "change_me") || strings.Contains(pass, "replace_with")) {
		return "", fmt.Errorf("refusing to start in production with placeholder %s_DB_PASSWORD", prefix)
	}

	u := &url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(user, pass),
		Host:     host + ":" + port,
		Path:     "/" + dbName,
		RawQuery: "sslmode=disable",
	}
	return u.String(), nil
}

func getSecret(key, fallback string) (string, error) {
	if filePath := strings.TrimSpace(os.Getenv(key + "_FILE")); filePath != "" {
		raw, err := os.ReadFile(filePath)
		if err != nil {
			return "", fmt.Errorf("read secret file %s (%s_FILE): %w", filePath, key, err)
		}
		return strings.TrimRight(string(raw), "\r\n"), nil
	}
	if v, ok := os.LookupEnv(key); ok {
		return v, nil
	}
	return fallback, nil
}

func getEnv(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok {
		return v
	}
	return fallback
}

func getEnvInt(key string, fallback int) int {
	raw := strings.TrimSpace(getEnv(key, ""))
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	return v
}

func getEnvBool(key string, fallback bool) bool {
	raw := strings.ToLower(strings.TrimSpace(getEnv(key, "")))
	switch raw {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return fallback
	}
}
