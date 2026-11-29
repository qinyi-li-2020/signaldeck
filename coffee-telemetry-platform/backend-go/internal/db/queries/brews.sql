-- name: CreateBrewSession :one
INSERT INTO brew_sessions (
    id,
    bean_id,
    bag_id,
    title,
    recorded_at,
    video_path,
    status,
    summary
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8
)
RETURNING id, bean_id, bag_id, title, recorded_at, video_path, status, error_message, summary, created_at, updated_at;

-- name: ListBrewSessions :many
SELECT id, bean_id, bag_id, title, recorded_at, video_path, status, error_message, summary, created_at, updated_at
FROM brew_sessions
ORDER BY recorded_at DESC, created_at DESC
LIMIT $1 OFFSET $2;

-- name: CountBrewSessions :one
SELECT COUNT(*)::bigint AS total
FROM brew_sessions;

-- name: GetBrewSessionByID :one
SELECT id, bean_id, bag_id, title, recorded_at, video_path, status, error_message, summary, created_at, updated_at
FROM brew_sessions
WHERE id = $1;

-- name: ListPendingSessionIDs :many
SELECT id
FROM brew_sessions
WHERE status IN ('queued', 'processing')
ORDER BY created_at ASC;

-- name: ListCompletedSessions :many
SELECT id, bean_id, bag_id, title, recorded_at, video_path, status, error_message, summary, created_at, updated_at
FROM brew_sessions
WHERE status = 'completed'
ORDER BY recorded_at DESC;

-- name: UpdateBrewSessionStatus :one
UPDATE brew_sessions
SET status = $2,
    error_message = $3,
    updated_at = NOW()
WHERE id = $1
RETURNING id, bean_id, bag_id, title, recorded_at, video_path, status, error_message, summary, created_at, updated_at;

-- name: CompleteBrewSession :one
UPDATE brew_sessions
SET status = 'completed',
    error_message = NULL,
    summary = summary || $2::jsonb,
    updated_at = NOW()
WHERE id = $1
RETURNING id, bean_id, bag_id, title, recorded_at, video_path, status, error_message, summary, created_at, updated_at;

-- name: UpdateBrewSessionSummaryAndQueue :one
UPDATE brew_sessions
SET status = 'queued',
    error_message = NULL,
    summary = summary || $2::jsonb,
    updated_at = NOW()
WHERE id = $1
RETURNING id, bean_id, bag_id, title, recorded_at, video_path, status, error_message, summary, created_at, updated_at;

-- name: UpdateBrewSessionMetadata :one
UPDATE brew_sessions
SET title = $2,
    recorded_at = $3,
    bean_id = $4,
    bag_id = $5,
    summary = summary || $6::jsonb,
    updated_at = NOW()
WHERE id = $1
RETURNING id, bean_id, bag_id, title, recorded_at, video_path, status, error_message, summary, created_at, updated_at;

-- name: DeleteBrewSession :one
DELETE FROM brew_sessions
WHERE id = $1
RETURNING id, video_path;

-- name: ListCurvePointsBySession :many
SELECT id, session_id, elapsed_ms, weight_g, flow_rate_gps
FROM brew_curve_points
WHERE session_id = $1
ORDER BY elapsed_ms ASC;

-- name: DeleteCurvePointsBySession :exec
DELETE FROM brew_curve_points
WHERE session_id = $1;

-- name: BulkInsertCurvePoints :copyfrom
INSERT INTO brew_curve_points (
    session_id,
    elapsed_ms,
    weight_g,
    flow_rate_gps
) VALUES (
    $1, $2, $3, $4
);
