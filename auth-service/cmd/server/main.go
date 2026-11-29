package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"momology-auth-service/internal/auth"
	"momology-auth-service/internal/config"
	"momology-auth-service/internal/httpapi"
	"momology-auth-service/migrations"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe local /api/v1/health and exit")
	flag.Parse()

	if *healthcheck {
		port := os.Getenv("PORT")
		if port == "" {
			port = "8082"
		}
		client := &http.Client{Timeout: 3 * time.Second}
		resp, err := client.Get("http://127.0.0.1:" + port + "/api/v1/health")
		if err != nil || resp.StatusCode != http.StatusOK {
			os.Exit(1)
		}
		os.Exit(0)
	}

	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

	cfg, err := config.Load()
	if err != nil {
		logger.Error("invalid auth-service configuration", "err", err)
		os.Exit(1)
	}

	rootCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	authPool, err := connectPool(rootCtx, cfg.AuthDatabaseURL)
	if err != nil {
		logger.Error("failed to connect momology_auth DB", "err", err)
		os.Exit(1)
	}
	defer authPool.Close()

	if err := migrations.Run(rootCtx, authPool, "auth"); err != nil {
		logger.Error("auth migrations failed", "err", err)
		os.Exit(1)
	}

	authSvc := auth.NewService(authPool, cfg.AuthEncryptionKey, cfg.SessionTTL, cfg.RequireMFAForMarkets, logger)
	authSvc.SetTOTPIssuer(cfg.TOTPIssuer)
	if err := authSvc.EnsureInitialAdmin(rootCtx, cfg.AdminUsername, cfg.AdminPassword); err != nil {
		logger.Error("failed to seed initial superadmin", "err", err)
		os.Exit(1)
	}

	go func() {
		t := time.NewTicker(1 * time.Hour)
		defer t.Stop()
		for {
			select {
			case <-rootCtx.Done():
				return
			case <-t.C:
				authSvc.CleanupExpiredSessions(rootCtx)
			}
		}
	}()

	api := httpapi.NewAPI(cfg, authSvc)
	router := httpapi.NewRouter(api)

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		logger.Info("auth-service listening",
			"port", cfg.Port,
			"cookie_domain", cfg.CookieDomain,
			"require_mfa_for_markets", cfg.RequireMFAForMarkets,
		)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server error", "err", err)
			stop()
		}
	}()

	<-rootCtx.Done()
	logger.Info("shutting down auth-service gracefully")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func connectPool(ctx context.Context, dsn string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = 10
	cfg.MinConns = 2
	cfg.MaxConnLifetime = 30 * time.Minute

	var lastErr error
	for attempt := 0; attempt < 10; attempt++ {
		pool, err := pgxpool.NewWithConfig(ctx, cfg)
		if err == nil {
			pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			err = pool.Ping(pingCtx)
			cancel()
			if err == nil {
				return pool, nil
			}
			pool.Close()
		}
		lastErr = err
		time.Sleep(time.Duration(attempt+1) * 500 * time.Millisecond)
	}
	return nil, fmt.Errorf("postgres connect failed after retries: %w", lastErr)
}
