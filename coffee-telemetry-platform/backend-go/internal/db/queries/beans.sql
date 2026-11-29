-- name: CreateCoffeeBean :one
INSERT INTO coffee_beans (
    id,
    roaster,
    bean_name,
    version,
    roast_level,
    origins,
    tasting_notes
) VALUES (
    $1, $2, $3, $4, $5, $6, $7
)
RETURNING id, roaster, bean_name, version, roast_level, origins, tasting_notes, created_at, updated_at;

-- name: GetCoffeeBeanByID :one
SELECT id, roaster, bean_name, version, roast_level, origins, tasting_notes, created_at, updated_at
FROM coffee_beans
WHERE id = $1;

-- name: FindCoffeeBeanByIdentity :one
SELECT id, roaster, bean_name, version, roast_level, origins, tasting_notes, created_at, updated_at
FROM coffee_beans
WHERE LOWER(roaster) = LOWER($1)
  AND LOWER(bean_name) = LOWER($2)
  AND LOWER(version) = LOWER($3);

-- name: ListCoffeeBeans :many
SELECT
    b.id,
    b.roaster,
    b.bean_name,
    b.version,
    b.roast_level,
    b.origins,
    b.tasting_notes,
    b.created_at,
    b.updated_at,
    COUNT(s.id)::bigint AS brew_count,
    MAX(NULLIF(COALESCE(s.summary->'bean_profile'->>'roast_date', s.summary->>'roast_date', ''), '')) AS last_roast_date
FROM coffee_beans b
LEFT JOIN brew_sessions s ON s.bean_id = b.id
WHERE ($1::text = ''
    OR LOWER(b.bean_name) LIKE '%' || LOWER($1) || '%'
    OR LOWER(b.version) LIKE '%' || LOWER($1) || '%'
    OR LOWER(b.roaster) LIKE '%' || LOWER($1) || '%'
    OR LOWER(b.roaster || ' ' || b.bean_name || ' ' || b.version) LIKE '%' || LOWER($1) || '%')
GROUP BY b.id
ORDER BY b.updated_at DESC, b.created_at DESC;

-- name: UpdateCoffeeBean :one
UPDATE coffee_beans
SET roaster = $2,
    bean_name = $3,
    version = $4,
    roast_level = $5,
    origins = $6,
    tasting_notes = $7,
    updated_at = NOW()
WHERE id = $1
RETURNING id, roaster, bean_name, version, roast_level, origins, tasting_notes, created_at, updated_at;

-- name: DeleteCoffeeBean :one
DELETE FROM coffee_beans
WHERE id = $1
RETURNING id;

-- name: SyncBeanProfileToSessions :exec
UPDATE brew_sessions
SET summary = jsonb_set(
        summary,
        '{bean_profile}',
        COALESCE(summary->'bean_profile', '{}'::jsonb) || $2::jsonb,
        true
    ),
    updated_at = NOW()
WHERE bean_id = $1;
