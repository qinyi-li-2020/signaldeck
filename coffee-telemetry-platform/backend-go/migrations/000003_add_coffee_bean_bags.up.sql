CREATE TABLE coffee_bean_bags (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bean_id      UUID NOT NULL REFERENCES coffee_beans(id) ON DELETE CASCADE,
    roast_date   TEXT NOT NULL DEFAULT '',
    bag_weight_g DOUBLE PRECISION,
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'finished', 'frozen')),
    opened_at    TEXT NOT NULL DEFAULT '',
    notes        TEXT NOT NULL DEFAULT '',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_coffee_bean_bags_bean_id ON coffee_bean_bags (bean_id);
CREATE INDEX idx_coffee_bean_bags_status ON coffee_bean_bags (status);

ALTER TABLE brew_sessions
    ADD COLUMN bag_id UUID REFERENCES coffee_bean_bags(id) ON DELETE SET NULL;

CREATE INDEX idx_brew_sessions_bag_id ON brew_sessions (bag_id);

-- Backfill existing brews with bean_id + roast_date into coffee_bean_bags
INSERT INTO coffee_bean_bags (bean_id, roast_date, status)
SELECT DISTINCT
    s.bean_id,
    NULLIF(TRIM(COALESCE(s.summary->'bean_profile'->>'roast_date', s.summary->>'roast_date', '')), '') AS roast_date,
    'active'
FROM brew_sessions s
WHERE s.bean_id IS NOT NULL
  AND NULLIF(TRIM(COALESCE(s.summary->'bean_profile'->>'roast_date', s.summary->>'roast_date', '')), '') IS NOT NULL;

UPDATE brew_sessions s
SET bag_id = bag.id
FROM coffee_bean_bags bag
WHERE s.bean_id = bag.bean_id
  AND s.bag_id IS NULL
  AND bag.roast_date = NULLIF(TRIM(COALESCE(s.summary->'bean_profile'->>'roast_date', s.summary->>'roast_date', '')), '');
