-- name: CountUsers :one
SELECT COUNT(*)::bigint AS total
FROM users;

-- name: CountAdmins :one
SELECT COUNT(*)::bigint AS total
FROM users
WHERE role = 'admin';

-- name: CreateUser :one
INSERT INTO users (
    id,
    username,
    display_name,
    password_hash,
    role
) VALUES (
    $1, $2, $3, $4, $5
)
RETURNING id, username, display_name, password_hash, role, created_at, updated_at;

-- name: GetUserByID :one
SELECT id, username, display_name, password_hash, role, created_at, updated_at
FROM users
WHERE id = $1;

-- name: GetUserByUsername :one
SELECT id, username, display_name, password_hash, role, created_at, updated_at
FROM users
WHERE LOWER(username) = LOWER($1);

-- name: ListUsers :many
SELECT id, username, display_name, role, created_at, updated_at
FROM users
ORDER BY
  CASE role WHEN 'admin' THEN 0 ELSE 1 END,
  LOWER(username) ASC;

-- name: UpdateUserProfileAndRole :one
UPDATE users
SET display_name = $2,
    role = $3,
    updated_at = NOW()
WHERE id = $1
RETURNING id, username, display_name, password_hash, role, created_at, updated_at;

-- name: UpdateUserPasswordHash :one
UPDATE users
SET password_hash = $2,
    updated_at = NOW()
WHERE id = $1
RETURNING id, username, display_name, password_hash, role, created_at, updated_at;

-- name: DeleteUser :one
DELETE FROM users
WHERE id = $1
RETURNING id;

-- name: CreateUserSession :one
INSERT INTO user_sessions (
    token_hash,
    user_id,
    expires_at
) VALUES (
    $1, $2, $3
)
RETURNING token_hash, user_id, expires_at, created_at;

-- name: GetUserBySessionTokenHash :one
SELECT u.id, u.username, u.display_name, u.password_hash, u.role, u.created_at, u.updated_at
FROM user_sessions s
JOIN users u ON u.id = s.user_id
WHERE s.token_hash = $1
  AND s.expires_at > NOW();

-- name: DeleteUserSession :exec
DELETE FROM user_sessions
WHERE token_hash = $1;

-- name: DeleteUserSessionsByUserID :exec
DELETE FROM user_sessions
WHERE user_id = $1;

-- name: DeleteExpiredUserSessions :exec
DELETE FROM user_sessions
WHERE expires_at <= NOW();
