CREATE TABLE coffee_beans (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    roaster         TEXT NOT NULL DEFAULT '',
    bean_name       TEXT NOT NULL,
    version         TEXT NOT NULL DEFAULT 'v1',
    roast_level     TEXT NOT NULL DEFAULT '',
    origins         JSONB NOT NULL DEFAULT '[]'::jsonb,
    tasting_notes   JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_coffee_beans_identity
    ON coffee_beans (LOWER(roaster), LOWER(bean_name), LOWER(version));

CREATE INDEX idx_coffee_beans_search
    ON coffee_beans (LOWER(bean_name), LOWER(version), LOWER(roaster));

ALTER TABLE brew_sessions
    ADD COLUMN bean_id UUID REFERENCES coffee_beans(id) ON DELETE SET NULL;

CREATE INDEX idx_brew_sessions_bean_id ON brew_sessions (bean_id);
