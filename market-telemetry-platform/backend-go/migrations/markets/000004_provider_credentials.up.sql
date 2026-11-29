-- Encrypted provider API credentials configured via Admin Web UI (AES-256-GCM with MARKETS_ENCRYPTION_KEY).
-- Strictly isolated inside market_telemetry DB; never shares auth-service's AUTH_ENCRYPTION_KEY.

CREATE TABLE IF NOT EXISTS provider_credentials (
    provider    TEXT PRIMARY KEY,
    config_enc  BYTEA NOT NULL,
    updated_by  TEXT NOT NULL DEFAULT '',
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
