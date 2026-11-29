package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"coffee-telemetry-platform/backend-go/internal/config"
	"coffee-telemetry-platform/backend-go/internal/cvclient"
	"coffee-telemetry-platform/backend-go/internal/db"
	"coffee-telemetry-platform/backend-go/internal/handler"
	"coffee-telemetry-platform/backend-go/internal/queue"
	"coffee-telemetry-platform/backend-go/internal/service"

	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	}))
	slog.SetDefault(logger)

	cfg, err := config.Load()
	if err != nil {
		logger.Error("failed to load configuration", "error", err)
		os.Exit(1)
	}

	if err := os.MkdirAll(cfg.VideoStorageDir, 0o755); err != nil {
		logger.Error("failed to create video storage directory", "dir", cfg.VideoStorageDir, "error", err)
		os.Exit(1)
	}

	rootCtx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()

	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		logger.Error("invalid DATABASE_URL", "error", err)
		os.Exit(1)
	}
	poolCfg.MaxConns = 20
	poolCfg.MinConns = 2

	pool, err := pgxpool.NewWithConfig(rootCtx, poolCfg)
	if err != nil {
		logger.Error("failed to connect to postgres", "error", err)
		os.Exit(1)
	}
	defer pool.Close()

	if err := waitForPostgres(rootCtx, pool, logger); err != nil {
		logger.Error("postgres did not become ready", "error", err)
		os.Exit(1)
	}

	if err := db.RunMigrations(pool); err != nil {
		logger.Error("failed to apply database migrations", "error", err)
		os.Exit(1)
	}
	logger.Info("database migrations applied successfully")

	jobQueue := queue.NewMemoryQueue(cfg.WorkerConcurrency, cfg.QueueBufferSize, logger)
	cvClient := cvclient.New(cfg.CVServiceURL, cfg.CVHTTPTimeout)
	brewSvc := service.NewBrewService(pool, jobQueue, cvClient, cfg, logger)

	if cfg.AuthDatabaseURL != "" {
		authPoolCfg, err := pgxpool.ParseConfig(cfg.AuthDatabaseURL)
		if err != nil {
			logger.Warn("invalid AUTH_DATABASE_URL, falling back to legacy coffee auth only", "error", err)
		} else {
			authPoolCfg.MaxConns = 6
			authPoolCfg.MinConns = 1
			if authPool, err := pgxpool.NewWithConfig(rootCtx, authPoolCfg); err != nil {
				logger.Warn("failed to initialize momology_auth pool", "error", err)
			} else {
				defer authPool.Close()
				brewSvc.SetAuthPool(authPool)
				logger.Info("unified momology_auth SSO session validation enabled")
			}
		}
	}

	if err := brewSvc.EnsureInitialAdmin(rootCtx); err != nil {
		logger.Error("failed to ensure initial admin user", "error", err)
		os.Exit(1)
	}

	if err := jobQueue.Start(rootCtx, brewSvc.ProcessSession); err != nil {
		logger.Error("failed to start job queue", "error", err)
		os.Exit(1)
	}
	defer jobQueue.Stop()

	if err := brewSvc.RecoverPending(rootCtx); err != nil {
		logger.Error("failed to recover pending brew sessions", "error", err)
	}

	go func() {
		res, err := brewSvc.BackfillEspressoKPIs(rootCtx, false)
		if err != nil {
			logger.Warn("startup espresso KPI backfill stopped", "error", err)
			return
		}
		if res.Updated > 0 {
			logger.Info("backfilled espresso KPIs for existing brews", "updated", res.Updated, "total_completed", res.TotalCompleted)
		}
	}()

	brewHandler := handler.NewBrewHandler(brewSvc, cfg, logger)
	router := handler.NewRouter(brewHandler)

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           router,
		ReadHeaderTimeout: 30 * time.Second,
		ReadTimeout:       15 * time.Minute,
		WriteTimeout:      15 * time.Minute,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		logger.Info("Go core backend listening", "addr", srv.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("HTTP server error", "error", err)
			stopSignals()
		}
	}()

	<-rootCtx.Done()
	logger.Info("shutting down gracefully...")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("HTTP server shutdown error", "error", err)
	}
}

func waitForPostgres(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger) error {
	deadline := time.Now().Add(30 * time.Second)
	for {
		pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		err := pool.Ping(pingCtx)
		cancel()
		if err == nil {
			return nil
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			return err
		}
		logger.Warn("waiting for postgres...", "error", err)
		time.Sleep(1 * time.Second)
	}
}
