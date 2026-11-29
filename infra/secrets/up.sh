#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Portable SOPS + age -> RAM-only tmpfs -> Docker Compose Launcher
# Works identically on GCP, AWS, Hetzner, DigitalOcean, or any Linux VPS.
#
# Usage:
#   sudo ./infra/secrets/up.sh           # decrypts into RAM tmpfs & starts stack
#   sudo ./infra/secrets/up.sh --build   # rebuilds images and starts stack
# =============================================================================

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENCRYPTED_FILE="${SOPS_SECRETS_FILE:-$REPO_ROOT/secrets.enc.env}"
SECRETS_ROOT="${SECRETS_DIR:-/run/momology-secrets}"

if ! command -v sops >/dev/null 2>&1; then
  echo "[secrets] ERROR: 'sops' is not installed. See setup instructions." >&2
  exit 1
fi

if [[ ! -f "$ENCRYPTED_FILE" ]]; then
  echo "[secrets] ERROR: Encrypted secrets file not found: $ENCRYPTED_FILE" >&2
  echo "[secrets] Create it from infra/secrets/secrets.env.example using SOPS + age." >&2
  exit 1
fi

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "[secrets] ERROR: Please run with sudo/root so RAM-only tmpfs & strict UID ownership can be set." >&2
  exit 1
fi

# 1. Prepare RAM-only tmpfs mount (1 MiB, never written to SSD, wiped automatically on power-off)
mkdir -p "$SECRETS_ROOT"
chmod 0755 "$SECRETS_ROOT"
if ! mountpoint -q "$SECRETS_ROOT" 2>/dev/null; then
  mount -t tmpfs -o size=1m,mode=0755,noexec,nosuid,nodev tmpfs "$SECRETS_ROOT"
fi

# Least-privilege isolated subdirectories per container UID:
# - auth-service runs as distroless nonroot (UID/GID 65532) and solely owns momology_auth + TOTP key
# - markets-backend-go runs as distroless nonroot (UID/GID 65532) with ONLY market DB + feed keys
# - postgres:16-alpine runs as postgres (UID/GID 70)
# - coffee-backend-go reads only auth_db_password for shared momology_auth SSO
# - ai-gateway runs as node (UID/GID 1000) and reads ONLY ai_db_password
AUTH_DIR="$SECRETS_ROOT/auth"
MARKETS_DIR="$SECRETS_ROOT/markets"
POSTGRES_DIR="$SECRETS_ROOT/postgres"
COFFEE_DIR="$SECRETS_ROOT/coffee"
AI_DIR="$SECRETS_ROOT/ai"
mkdir -p "$AUTH_DIR" "$MARKETS_DIR" "$POSTGRES_DIR" "$COFFEE_DIR" "$AI_DIR"
rm -f "$AUTH_DIR"/* "$MARKETS_DIR"/* "$POSTGRES_DIR"/* "$COFFEE_DIR"/* "$AI_DIR"/*
chown root:65532 "$AUTH_DIR"
chmod 0750 "$AUTH_DIR"
chown root:65532 "$MARKETS_DIR"
chmod 0750 "$MARKETS_DIR"
chown root:70 "$POSTGRES_DIR"
chmod 0750 "$POSTGRES_DIR"
chown root:root "$COFFEE_DIR"
chmod 0700 "$COFFEE_DIR"
chown root:1000 "$AI_DIR"
chmod 0750 "$AI_DIR"

# Ensure persistent CLI OAuth directory exists with strict ownership for ai-gateway (UID 1000)
mkdir -p "$REPO_ROOT/data/ai-auth/antigravity" "$REPO_ROOT/data/ai-auth/codex"
chown -R 1000:1000 "$REPO_ROOT/data/ai-auth"
chmod 0700 "$REPO_ROOT/data/ai-auth" "$REPO_ROOT/data/ai-auth/antigravity" "$REPO_ROOT/data/ai-auth/codex"

write_secret_file() {
  local dir="$1"
  local gid="$2"
  local filename="$3"
  local value="$4"
  local path="$dir/$filename"
  umask 0277
  printf '%s' "$value" > "$path"
  chown "root:$gid" "$path"
  chmod 0440 "$path"
}

# 2. Decrypt SOPS file strictly in memory and distribute least-privilege secret files
echo "[secrets] Decrypting $(basename "$ENCRYPTED_FILE") into RAM tmpfs ($SECRETS_ROOT)..."
DECRYPTED="$(sops -d --input-type dotenv --output-type dotenv "$ENCRYPTED_FILE")"

declare -A KV=()
while IFS= read -r line || [[ -n "$line" ]]; do
  # Skip comments and empty lines
  [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
  if [[ "$line" == *=* ]]; then
    key="${line%%=*}"
    val="${line#*=}"
    # Strip optional surrounding single/double quotes
    val="${val%\"}"
    val="${val#\"}"
    val="${val%\'}"
    val="${val#\'}"
    KV["$key"]="$val"
  fi
done <<< "$DECRYPTED"
unset DECRYPTED

# Resolve AI DB password (or derive a strong fallback from POSTGRES_PASSWORD if not yet added to secrets.enc.env)
AI_DB_PASS="${KV[AI_DB_PASSWORD]:-}"
if [[ -z "$AI_DB_PASS" && -n "${KV[POSTGRES_PASSWORD]:-}" ]]; then
  echo "[secrets] INFO: AI_DB_PASSWORD not yet in secrets.enc.env; deriving deterministic secret (add AI_DB_PASSWORD via 'sops secrets.enc.env' when convenient)." >&2
  AI_DB_PASS="$(printf 'momology-ai-db:%s' "${KV[POSTGRES_PASSWORD]}" | sha256sum | awk '{print substr($1, 1, 40)}')"
fi

# Resolve Markets credential encryption key (strictly separate from AUTH_ENCRYPTION_KEY)
MARKETS_ENC_KEY="${KV[MARKETS_ENCRYPTION_KEY]:-}"
if [[ -z "$MARKETS_ENC_KEY" && -n "${KV[MARKETS_DB_PASSWORD]:-}" ]]; then
  echo "[secrets] INFO: MARKETS_ENCRYPTION_KEY not yet in secrets.enc.env; deriving deterministic 32-byte hex key (add MARKETS_ENCRYPTION_KEY via 'sops secrets.enc.env' when convenient)." >&2
  MARKETS_ENC_KEY="$(printf 'markets-cred-enc-v1:%s' "${KV[MARKETS_DB_PASSWORD]}" | sha256sum | awk '{print $1}')"
fi

# Postgres + bootstrap secrets (ONLY DB passwords — never sees Alpaca or TOTP keys)
write_secret_file "$POSTGRES_DIR" 70 "postgres_password"   "${KV[POSTGRES_PASSWORD]:-}"
write_secret_file "$POSTGRES_DIR" 70 "auth_db_password"    "${KV[AUTH_DB_PASSWORD]:-}"
write_secret_file "$POSTGRES_DIR" 70 "markets_db_password" "${KV[MARKETS_DB_PASSWORD]:-}"
write_secret_file "$POSTGRES_DIR" 70 "ai_db_password"      "$AI_DB_PASS"

# Standalone Auth service secrets (sole owner of momology_auth write access, bootstrap admin & TOTP key)
write_secret_file "$AUTH_DIR" 65532 "auth_db_password"    "${KV[AUTH_DB_PASSWORD]:-}"
write_secret_file "$AUTH_DIR" 65532 "auth_admin_password" "${KV[AUTH_ADMIN_PASSWORD]:-}"
write_secret_file "$AUTH_DIR" 65532 "auth_encryption_key" "${KV[AUTH_ENCRYPTION_KEY]:-}"

# Markets secrets (ONLY market DB + read-only market feed keys + dedicated markets key; ZERO auth DB or TOTP access)
write_secret_file "$MARKETS_DIR" 65532 "markets_db_password"    "${KV[MARKETS_DB_PASSWORD]:-}"
write_secret_file "$MARKETS_DIR" 65532 "markets_encryption_key" "$MARKETS_ENC_KEY"
write_secret_file "$MARKETS_DIR" 65532 "alpaca_api_key"         "${KV[ALPACA_API_KEY]:-}"
write_secret_file "$MARKETS_DIR" 65532 "alpaca_api_secret"      "${KV[ALPACA_API_SECRET]:-}"
write_secret_file "$MARKETS_DIR" 65532 "oanda_api_token"        "${KV[OANDA_API_TOKEN]:-}"
write_secret_file "$MARKETS_DIR" 65532 "oanda_account_id"       "${KV[OANDA_ACCOUNT_ID]:-}"
unset MARKETS_ENC_KEY

# Coffee secrets (file-mounted into /run/secrets; ZERO Markets API keys or TOTP encryption key)
write_secret_file "$COFFEE_DIR" 0 "coffee_database_url" "${KV[COFFEE_DATABASE_URL]:-}"
write_secret_file "$COFFEE_DIR" 0 "auth_db_password"    "${KV[AUTH_DB_PASSWORD]:-}"
write_secret_file "$COFFEE_DIR" 0 "auth_admin_password" "${KV[AUTH_ADMIN_PASSWORD]:-}"

# AI Gateway secret (ONLY ai_db_password — ZERO access to auth/markets/coffee DBs or API keys)
write_secret_file "$AI_DIR" 1000 "ai_db_password" "$AI_DB_PASS"
unset AI_DB_PASS

export SECRETS_DIR="$SECRETS_ROOT"

unset KV

echo "[secrets] Starting Docker Compose with RAM tmpfs secret overlay..."
cd "$REPO_ROOT"
exec docker compose -f docker-compose.yml -f compose.secrets.yaml up -d "$@"
