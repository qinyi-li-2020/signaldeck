#!/bin/sh
set -eu

# Idempotently create isolated least-privilege roles and databases for
# momology_auth and market_telemetry without touching coffee_telemetry.
# Supports both plain env vars and Docker/tmpfs *_FILE secret paths.

read_secret() {
  var_name="$1"
  file_var="${var_name}_FILE"
  eval file_path="\${$file_var:-}"
  if [ -n "$file_path" ] && [ -r "$file_path" ]; then
    tr -d '\r\n' < "$file_path"
    return 0
  fi
  eval val="\${$var_name:-}"
  printf '%s' "$val"
}

PGHOST="${PGHOST:-postgres}"
PGPORT="${PGPORT:-5432}"
PGUSER="${POSTGRES_USER:-coffee}"
PGPASSWORD="$(read_secret POSTGRES_PASSWORD)"
if [ -z "$PGPASSWORD" ]; then
  echo "[postgres-bootstrap] ERROR: POSTGRES_PASSWORD or POSTGRES_PASSWORD_FILE is required" >&2
  exit 1
fi
export PGPASSWORD

AUTH_DB_NAME="${AUTH_DB_NAME:-momology_auth}"
AUTH_DB_USER="${AUTH_DB_USER:-auth_app}"
AUTH_DB_PASSWORD="$(read_secret AUTH_DB_PASSWORD)"
if [ -z "$AUTH_DB_PASSWORD" ]; then
  echo "[postgres-bootstrap] ERROR: AUTH_DB_PASSWORD or AUTH_DB_PASSWORD_FILE is required" >&2
  exit 1
fi

MARKETS_DB_NAME="${MARKETS_DB_NAME:-market_telemetry}"
MARKETS_DB_USER="${MARKETS_DB_USER:-markets_app}"
MARKETS_DB_PASSWORD="$(read_secret MARKETS_DB_PASSWORD)"
if [ -z "$MARKETS_DB_PASSWORD" ]; then
  echo "[postgres-bootstrap] ERROR: MARKETS_DB_PASSWORD or MARKETS_DB_PASSWORD_FILE is required" >&2
  exit 1
fi

AI_DB_NAME="${AI_DB_NAME:-momology_ai}"
AI_DB_USER="${AI_DB_USER:-ai_app}"
AI_DB_PASSWORD="$(read_secret AI_DB_PASSWORD)"
if [ -z "$AI_DB_PASSWORD" ]; then
  echo "[postgres-bootstrap] ERROR: AI_DB_PASSWORD or AI_DB_PASSWORD_FILE is required" >&2
  exit 1
fi

psql_admin() {
  psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 "$@"
}

ensure_role_and_db() {
  role="$1"
  pass="$2"
  db="$3"

  psql_admin -v role="$role" -v pass="$pass" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE', :'role', :'pass')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'role') \gexec

SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE', :'role', :'pass') \gexec
SQL

  psql_admin -v role="$role" -v db="$db" <<'SQL'
SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'role')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') \gexec

SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'db') \gexec
SELECT format('GRANT ALL PRIVILEGES ON DATABASE %I TO %I', :'db', :'role') \gexec
SQL

  psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$db" -v ON_ERROR_STOP=1 -v role="$role" <<'SQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SELECT format('GRANT ALL ON SCHEMA public TO %I', :'role') \gexec
SQL
}

echo "[postgres-bootstrap] Ensuring isolated roles and databases..."
ensure_role_and_db "$AUTH_DB_USER" "$AUTH_DB_PASSWORD" "$AUTH_DB_NAME"
ensure_role_and_db "$MARKETS_DB_USER" "$MARKETS_DB_PASSWORD" "$MARKETS_DB_NAME"
ensure_role_and_db "$AI_DB_USER" "$AI_DB_PASSWORD" "$AI_DB_NAME"
echo "[postgres-bootstrap] Done: ${AUTH_DB_NAME} (${AUTH_DB_USER}), ${MARKETS_DB_NAME} (${MARKETS_DB_USER}), ${AI_DB_NAME} (${AI_DB_USER})."
