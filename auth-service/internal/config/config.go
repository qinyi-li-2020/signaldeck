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

type Config struct {
	AppEnv               string
	SiteName             string
	RootDomain           string
	TOTPIssuer           string
	Port                 string
	AuthDatabaseURL      string
	AdminUsername        string
	AdminPassword        string
	CookieSecure         bool
	CookieDomain         string
	SessionTTL           time.Duration
	AuthEncryptionKey    []byte
	RequireMFAForMarkets bool
	AllowedOrigins       []string
	TrustProxyHeaders    bool
}

const (
	devAuthEncryptionKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	devAdminPassword     = "coffee_admin_change_me"
	devAuthDBPassword    = "auth_dev_password_change_me"
)

func Load() (Config, error) {
	appEnv := strings.ToLower(strings.TrimSpace(getEnv("APP_ENV", "development")))
	cookieSecure := getEnvBool("AUTH_COOKIE_SECURE", false)
	isProd := appEnv == "production" || appEnv == "prod" || cookieSecure

	encKeyHex, err := getSecret("AUTH_ENCRYPTION_KEY", devAuthEncryptionKey)
	if err != nil {
		return Config{}, err
	}
	encKeyHex = strings.TrimSpace(encKeyHex)
	encKey, err := hex.DecodeString(encKeyHex)
	if err != nil || len(encKey) != 32 {
		return Config{}, fmt.Errorf("AUTH_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes)")
	}
	if isProd && strings.EqualFold(encKeyHex, devAuthEncryptionKey) {
		return Config{}, fmt.Errorf("refusing to start in production with placeholder AUTH_ENCRYPTION_KEY; generate a unique key via `openssl rand -hex 32` or `./scripts/setup.sh`")
	}

	adminPassword, err := getSecret("AUTH_ADMIN_PASSWORD", devAdminPassword)
	if err != nil {
		return Config{}, err
	}
	if isProd && (strings.TrimSpace(adminPassword) == "" || adminPassword == devAdminPassword || strings.Contains(adminPassword, "change_me") || strings.Contains(adminPassword, "replace_with")) {
		return Config{}, fmt.Errorf("refusing to start in production with placeholder AUTH_ADMIN_PASSWORD; set a strong password or run `./scripts/setup.sh`")
	}

	authDBURL, err := resolveDatabaseURL("AUTH", "auth_app", devAuthDBPassword, "momology_auth", isProd)
	if err != nil {
		return Config{}, err
	}

	ttlDays := getEnvInt("AUTH_SESSION_TTL_DAYS", 14)
	if ttlDays < 1 {
		ttlDays = 14
	}

	originsRaw := getEnv("AUTH_ALLOWED_ORIGINS", getEnv("MARKETS_ALLOWED_ORIGINS", "http://localhost:5174,http://localhost:5175,http://localhost:8088,http://localhost:8089,http://localhost:8090"))
	var origins []string
	for _, part := range strings.Split(originsRaw, ",") {
		p := strings.TrimSpace(strings.TrimRight(part, "/"))
		if p != "" {
			origins = append(origins, p)
		}
	}

	siteName := strings.TrimSpace(getEnv("SITE_NAME", "Personal Server"))
	if siteName == "" {
		siteName = "Personal Server"
	}
	rootDomain := strings.TrimSpace(getEnv("ROOT_DOMAIN", "localhost"))
	if rootDomain == "" {
		rootDomain = "localhost"
	}
	totpIssuer := strings.TrimSpace(getEnv("AUTH_TOTP_ISSUER", ""))
	if totpIssuer == "" {
		totpIssuer = siteName
	}

	return Config{
		AppEnv:               appEnv,
		SiteName:             siteName,
		RootDomain:           rootDomain,
		TOTPIssuer:           totpIssuer,
		Port:                 getEnv("PORT", "8082"),
		AuthDatabaseURL:      authDBURL,
		AdminUsername:        getEnv("AUTH_ADMIN_USERNAME", "admin"),
		AdminPassword:        adminPassword,
		CookieSecure:         cookieSecure,
		CookieDomain:         strings.TrimSpace(getEnv("AUTH_COOKIE_DOMAIN", "")),
		SessionTTL:           time.Duration(ttlDays) * 24 * time.Hour,
		AuthEncryptionKey:    encKey,
		RequireMFAForMarkets: getEnvBool("AUTH_REQUIRE_MFA_FOR_MARKETS", false),
		AllowedOrigins:       origins,
		TrustProxyHeaders:    getEnvBool("TRUST_PROXY_HEADERS", true),
	}, nil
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
