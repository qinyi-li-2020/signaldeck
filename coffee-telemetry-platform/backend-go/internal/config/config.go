package config

import (
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Port               string
	DatabaseURL        string
	AuthDatabaseURL    string
	VideoStorageDir    string
	MaxUploadBytes     int64
	WorkerConcurrency  int
	QueueBufferSize    int
	SampleIntervalMs   int
	CVServiceURL       string
	CVHTTPTimeout      time.Duration
	AuthAdminUsername  string
	AuthAdminPassword  string
	AuthCookieSecure   bool
	AuthSessionTTLDays int
}

func Load() (*Config, error) {
	maxUploadMB := getEnvInt("MAX_UPLOAD_MB", 500)
	if maxUploadMB <= 0 {
		maxUploadMB = 500
	}

	workerConcurrency := getEnvInt("WORKER_CONCURRENCY", 2)
	if workerConcurrency <= 0 {
		workerConcurrency = 1
	}

	queueBufferSize := getEnvInt("QUEUE_BUFFER_SIZE", 128)
	if queueBufferSize <= 0 {
		queueBufferSize = 64
	}

	sampleIntervalMs := getEnvInt("SAMPLE_INTERVAL_MS", 200)
	if sampleIntervalMs <= 0 {
		sampleIntervalMs = 200
	}

	cvTimeoutSec := getEnvInt("CV_HTTP_TIMEOUT_SEC", 600)
	if cvTimeoutSec <= 0 {
		cvTimeoutSec = 600
	}

	appEnv := strings.ToLower(strings.TrimSpace(getEnv("APP_ENV", "development")))
	cookieSecure := getEnvBool("AUTH_COOKIE_SECURE", false)
	isProd := appEnv == "production" || appEnv == "prod" || cookieSecure

	dbURL := getEnvOrFile("DATABASE_URL", "postgres://coffee:coffee_dev_password_change_me@localhost:5432/coffee_telemetry?sslmode=disable")
	if dbURL == "" {
		return nil, fmt.Errorf("DATABASE_URL is required")
	}
	if isProd && (strings.Contains(dbURL, "coffee_dev_password_change_me") || strings.Contains(dbURL, "replace_with")) {
		return nil, fmt.Errorf("refusing to start in production with placeholder DATABASE_URL")
	}

	adminPass := getEnvOrFile("AUTH_ADMIN_PASSWORD", "coffee_admin_change_me")
	if isProd && (strings.TrimSpace(adminPass) == "" || adminPass == "coffee_admin_change_me" || strings.Contains(adminPass, "change_me") || strings.Contains(adminPass, "replace_with")) {
		return nil, fmt.Errorf("refusing to start in production with placeholder AUTH_ADMIN_PASSWORD")
	}

	sessionTTLDays := getEnvInt("AUTH_SESSION_TTL_DAYS", 30)
	if sessionTTLDays <= 0 {
		sessionTTLDays = 30
	}

	authDBURL := resolveAuthDatabaseURL()

	return &Config{
		Port:               getEnv("PORT", "8080"),
		DatabaseURL:        dbURL,
		AuthDatabaseURL:    authDBURL,
		VideoStorageDir:    getEnv("VIDEO_STORAGE_DIR", "/data/videos"),
		MaxUploadBytes:     int64(maxUploadMB) * 1024 * 1024,
		WorkerConcurrency:  workerConcurrency,
		QueueBufferSize:    queueBufferSize,
		SampleIntervalMs:   sampleIntervalMs,
		CVServiceURL:       getEnv("CV_SERVICE_URL", "http://cv-worker:8000"),
		CVHTTPTimeout:      time.Duration(cvTimeoutSec) * time.Second,
		AuthAdminUsername:  getEnv("AUTH_ADMIN_USERNAME", "admin"),
		AuthAdminPassword:  adminPass,
		AuthCookieSecure:   cookieSecure,
		AuthSessionTTLDays: sessionTTLDays,
	}, nil
}

func resolveAuthDatabaseURL() string {
	if direct := strings.TrimSpace(getEnvOrFile("AUTH_DATABASE_URL", "")); direct != "" {
		return direct
	}
	host := strings.TrimSpace(os.Getenv("AUTH_DB_HOST"))
	if host == "" {
		return ""
	}
	port := getEnv("AUTH_DB_PORT", "5432")
	dbName := getEnv("AUTH_DB_NAME", "momology_auth")
	user := getEnv("AUTH_DB_USER", "auth_app")
	pass := getEnvOrFile("AUTH_DB_PASSWORD", "")
	if pass == "" {
		return ""
	}
	u := &url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(user, pass),
		Host:     host + ":" + port,
		Path:     dbName,
		RawQuery: "sslmode=disable",
	}
	return u.String()
}

func getEnvOrFile(key, fallback string) string {
	if filePath := strings.TrimSpace(os.Getenv(key + "_FILE")); filePath != "" {
		if b, err := os.ReadFile(filePath); err == nil {
			val := strings.TrimSpace(string(b))
			if val != "" {
				return val
			}
		}
	}
	return getEnv(key, fallback)
}

func getEnvBool(key string, fallback bool) bool {
	val, ok := os.LookupEnv(key)
	if !ok || val == "" {
		return fallback
	}
	parsed, err := strconv.ParseBool(val)
	if err != nil {
		return fallback
	}
	return parsed
}

func getEnv(key, fallback string) string {
	if val, ok := os.LookupEnv(key); ok && val != "" {
		return val
	}
	return fallback
}

func getEnvInt(key string, fallback int) int {
	val, ok := os.LookupEnv(key)
	if !ok || val == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(val)
	if err != nil {
		return fallback
	}
	return parsed
}
