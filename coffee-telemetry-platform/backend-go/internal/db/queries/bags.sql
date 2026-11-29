-- name: CreateCoffeeBeanBag :one
INSERT INTO coffee_bean_bags (
    id,
    bean_id,
    roast_date,
    bag_weight_g,
    status,
    opened_at,
    notes
) VALUES (
    $1, $2, $3, $4, $5, $6, $7
)
RETURNING id, bean_id, roast_date, bag_weight_g, status, opened_at, notes, created_at, updated_at;

-- name: GetCoffeeBeanBagByID :one
SELECT id, bean_id, roast_date, bag_weight_g, status, opened_at, notes, created_at, updated_at
FROM coffee_bean_bags
WHERE id = $1;

-- name: FindCoffeeBeanBagByBeanAndRoastDate :one
SELECT id, bean_id, roast_date, bag_weight_g, status, opened_at, notes, created_at, updated_at
FROM coffee_bean_bags
WHERE bean_id = $1
  AND roast_date = $2
ORDER BY
  CASE status WHEN 'active' THEN 0 WHEN 'frozen' THEN 1 ELSE 2 END,
  created_at DESC
LIMIT 1;

-- name: ListCoffeeBeanBags :many
SELECT
    bag.id,
    bag.bean_id,
    bag.roast_date,
    bag.bag_weight_g,
    bag.status,
    bag.opened_at,
    bag.notes,
    bag.created_at,
    bag.updated_at,
    COUNT(s.id)::bigint AS brew_count,
    COALESCE(SUM(CASE
        WHEN (s.summary->'brew_setup'->>'dose_g') ~ '^[0-9]+(\.[0-9]+)?$'
        THEN (s.summary->'brew_setup'->>'dose_g')::double precision
        ELSE 0
    END), 0)::double precision AS total_dose_g
FROM coffee_bean_bags bag
LEFT JOIN brew_sessions s ON s.bag_id = bag.id
WHERE ($1::uuid IS NULL OR bag.bean_id = $1)
  AND ($2::text = '' OR bag.status = $2)
GROUP BY bag.id
ORDER BY
  CASE bag.status WHEN 'active' THEN 0 WHEN 'frozen' THEN 1 ELSE 2 END,
  bag.roast_date DESC,
  bag.created_at DESC;

-- name: UpdateCoffeeBeanBag :one
UPDATE coffee_bean_bags
SET roast_date = $2,
    bag_weight_g = $3,
    status = $4,
    opened_at = $5,
    notes = $6,
    updated_at = NOW()
WHERE id = $1
RETURNING id, bean_id, roast_date, bag_weight_g, status, opened_at, notes, created_at, updated_at;

-- name: DeleteCoffeeBeanBag :one
DELETE FROM coffee_bean_bags
WHERE id = $1
RETURNING id;

-- name: SyncBagRoastDateToSessions :exec
UPDATE brew_sessions
SET summary = jsonb_set(
        summary || jsonb_build_object('roast_date', $2::text),
        '{bean_profile}',
        COALESCE(summary->'bean_profile', '{}'::jsonb) || jsonb_build_object('roast_date', $2::text),
        true
    ),
    updated_at = NOW()
WHERE bag_id = $1;
