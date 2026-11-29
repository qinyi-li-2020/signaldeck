CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE brew_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title           TEXT NOT NULL,
    recorded_at     TIMESTAMPTZ NOT NULL,
    video_path      TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'queued',
    error_message   TEXT,
    summary         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_brew_status CHECK (status IN ('queued', 'processing', 'completed', 'failed'))
);

CREATE INDEX idx_brew_sessions_recorded_at ON brew_sessions (recorded_at DESC);
CREATE INDEX idx_brew_sessions_status ON brew_sessions (status) WHERE status IN ('queued', 'processing');

CREATE TABLE brew_curve_points (
    id              BIGSERIAL PRIMARY KEY,
    session_id      UUID NOT NULL REFERENCES brew_sessions(id) ON DELETE CASCADE,
    elapsed_ms      INTEGER NOT NULL,
    weight_g        NUMERIC(7, 1) NOT NULL,
    flow_rate_gps   NUMERIC(6, 2) NOT NULL,
    CONSTRAINT uq_session_elapsed UNIQUE (session_id, elapsed_ms)
);

CREATE INDEX idx_brew_curve_points_session_elapsed ON brew_curve_points (session_id, elapsed_ms ASC);
