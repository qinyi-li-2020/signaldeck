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

	"market-telemetry-platform/backend-go/internal/authclient"
	"market-telemetry-platform/backend-go/internal/catalog"
	"market-telemetry-platform/backend-go/internal/config"
	"market-telemetry-platform/backend-go/internal/credentials"
	"market-telemetry-platform/backend-go/internal/engine"
	"market-telemetry-platform/backend-go/internal/feed"
	"market-telemetry-platform/backend-go/internal/httpapi"
	"market-telemetry-platform/backend-go/internal/intel"
	"market-telemetry-platform/backend-go/internal/ws"
	"market-telemetry-platform/backend-go/migrations"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe local /api/v1/health and exit")
	flag.Parse()

	if *healthcheck {
		port := os.Getenv("PORT")
		if port == "" {
			port = "8081"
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
		logger.Error("invalid configuration", "err", err)
		os.Exit(1)
	}

	rootCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// 1. Connect exclusively to isolated market_telemetry DB (no auth DB credentials in Markets!)
	marketsPool, err := connectPool(rootCtx, cfg.MarketsDatabaseURL)
	if err != nil {
		logger.Error("failed to connect market_telemetry DB", "err", err)
		os.Exit(1)
	}
	defer marketsPool.Close()

	// 2. Run embedded Markets SQL migrations
	if err := migrations.Run(rootCtx, marketsPool, "markets"); err != nil {
		logger.Error("markets migrations failed", "err", err)
		os.Exit(1)
	}

	// 3. Initialize HTTP auth client delegating session verification to standalone auth-service
	authClient := authclient.New(cfg.AuthServiceURL, cfg.RequireMFAForMarkets, logger)

	// 3b. Resolve encrypted DB-saved provider credentials (falling back to env/SOPS if not overridden in Web UI)
	credsStore := credentials.NewStore(
		marketsPool,
		cfg.MarketsEncryptionKey,
		credentials.AlpacaCreds{
			APIKey:    cfg.AlpacaAPIKey,
			APISecret: cfg.AlpacaAPISecret,
			DataFeed:  cfg.AlpacaDataFeed,
		},
		credentials.OandaCreds{
			APIToken:  cfg.OandaAPIToken,
			AccountID: cfg.OandaAccountID,
			Env:       cfg.OandaEnv,
		},
	)
	alpacaCreds, alpacaMeta, err := credsStore.ResolveAlpaca(rootCtx)
	if err != nil {
		logger.Warn("failed to decrypt saved alpaca credentials; falling back to env", "err", err)
	}
	oandaCreds, oandaMeta, err := credsStore.ResolveOanda(rootCtx)
	if err != nil {
		logger.Warn("failed to decrypt saved oanda credentials; falling back to env", "err", err)
	}

	alpacaWS := cfg.AlpacaWSURL
	if alpacaCreds.DataFeed == "sip" {
		alpacaWS = "wss://stream.data.alpaca.markets/v2/sip"
	} else if alpacaCreds.DataFeed == "iex" {
		alpacaWS = "wss://stream.data.alpaca.markets/v2/iex"
	}

	// 4. Initialize pluggable upstream feeds + in-memory streaming engine + WS hub
	binance := feed.NewBinanceProvider(cfg.BinanceWSURL, cfg.BinanceRESTURL, logger)
	alpaca := feed.NewAlpacaProvider(alpacaCreds.APIKey, alpacaCreds.APISecret, alpacaCreds.DataFeed, alpacaWS, cfg.AlpacaRESTURL, logger)
	oanda := feed.NewOandaProvider(oandaCreds.APIToken, oandaCreds.AccountID, oandaCreds.Env, cfg.OandaRESTURL, cfg.OandaStreamURL, logger)

	providersList := []feed.Provider{binance, alpaca, oanda}
	store := engine.NewStore(marketsPool)
	eng := engine.New(store, providersList, logger)
	hub := ws.NewHub(eng, authClient, cfg.AllowedOrigins, cfg.MaxWSConnsPerIP, cfg.CoalesceInterval, logger)

	eng.SetListeners(hub.BroadcastEvent, hub.BroadcastProviderStatus)

	if err := eng.Start(rootCtx); err != nil {
		logger.Error("failed to start market streaming engine", "err", err)
		os.Exit(1)
	}

	// 4b. Initialize Markets Intelligence service (daily bar archive sync + deterministic analog/risk engine + Alpaca news)
	intelSvc := intel.NewService(marketsPool, eng, providersList, alpacaCreds.APIKey, alpacaCreds.APISecret, cfg.AlpacaRESTURL, logger)
	intelSvc.StartSyncLoop(rootCtx)

	cat := catalog.New(catalog.Config{
		BinanceRESTURL:  cfg.BinanceRESTURL,
		AlpacaTradeURL:  cfg.AlpacaTradeURL,
		AlpacaAPIKey:    alpacaCreds.APIKey,
		AlpacaAPISecret: alpacaCreds.APISecret,
		OandaRESTURL:    cfg.OandaRESTURL,
		OandaAPIToken:   oandaCreds.APIToken,
		OandaAccountID:  oandaCreds.AccountID,
		OandaEnv:        oandaCreds.Env,
	}, logger)
	cat.Start(rootCtx)

	// 5. Start HTTP / WebSocket Server
	api := httpapi.NewAPI(cfg, authClient)
	marketHandlers := httpapi.NewMarketHandlers(api, eng, hub, cat)
	intelHandlers := httpapi.NewIntelHandlers(api, eng, intelSvc)
	integrationsHandlers := httpapi.NewIntegrationsHandlers(api, credsStore, alpaca, oanda, intelSvc, cat)
	router := httpapi.NewRouter(api, marketHandlers, intelHandlers, integrationsHandlers)

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		logger.Info("markets-backend-go listening",
			"port", cfg.Port,
			"auth_service_url", cfg.AuthServiceURL,
			"alpaca_configured", alpacaCreds.Configured(),
			"alpaca_source", alpacaMeta.Source,
			"alpaca_feed", alpacaCreds.DataFeed,
			"oanda_configured", oandaCreds.Configured(),
			"oanda_source", oandaMeta.Source,
			"oanda_env", oandaCreds.Env,
			"require_mfa_for_markets", cfg.RequireMFAForMarkets,
		)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server error", "err", err)
			stop()
		}
	}()

	<-rootCtx.Done()
	logger.Info("shutting down markets-backend-go gracefully")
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
