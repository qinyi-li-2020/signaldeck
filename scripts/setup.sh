#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Personal Server — Interactive Open-Source Bootstrap & Secret Generator
#
# Supports two deployment modes:
#   1. Simple `.env` mode (chmod 600 .env) — zero extra host tools required
#   2. Hardened SOPS + age mode — encrypts all secrets into `secrets.enc.env`
#      and decrypts strictly into RAM-only tmpfs via `sudo ./infra/secrets/up.sh`
#
# Optional market data API keys (Alpaca, OANDA) and AI CLI logins (Antigravity,
# Codex) can be skipped here and configured later inside the Website Admin UI
# under Identity Portal -> Integrations!
# =============================================================================

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

rand_hex() {
  local bytes="${1:-32}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif [[ -r /dev/urandom ]]; then
    od -An -tx1 -N "$bytes" /dev/urandom | tr -d ' \n'
  else
    echo "ERROR: Neither openssl nor /dev/urandom is available." >&2
    exit 1
  fi
}

rand_pass() {
  # URL-safe alphanumeric secret (32 chars) safe inside Postgres DSNs
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 36 | tr -dc 'A-Za-z0-9' | head -c 32
  else
    LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 32
  fi
}

prompt() {
  local label="$1"
  local default="${2:-}"
  local val=""
  if [[ -n "$default" ]]; then
    read -r -p "$label [$default]: " val
    echo "${val:-$default}"
  else
    read -r -p "$label: " val
    echo "$val"
  fi
}

prompt_secret() {
  local label="$1"
  local val=""
  read -r -s -p "$label: " val
  echo "" >&2
  echo "$val"
}

echo "============================================================"
echo "  Personal Server — Initial Setup & Secret Bootstrapper"
echo "============================================================"
echo ""

echo "Select deployment environment:"
echo "  1) Local development (http://localhost:8090, :8089, :8088)"
echo "  2) Production VPS (HTTPS + custom domain + strict secret checks)"
ENV_CHOICE="$(prompt "Choice (1 or 2)" "1")"

if [[ "$ENV_CHOICE" == "2" ]]; then
  APP_ENV="production"
  ROOT_DOMAIN="$(prompt "Your root domain (e.g. example.com)" "example.com")"
  ROOT_DOMAIN="${ROOT_DOMAIN#https://}"
  ROOT_DOMAIN="${ROOT_DOMAIN#http://}"
  ROOT_DOMAIN="${ROOT_DOMAIN%/}"
  SITE_NAME="$(prompt "Display site name" "$ROOT_DOMAIN")"
  HOME_SITE_ADDRESS="$ROOT_DOMAIN"
  HOME_WWW_ADDRESS="www.$ROOT_DOMAIN"
  HOME_CANONICAL_URL="https://$ROOT_DOMAIN"
  SITE_ADDRESS="coffee.$ROOT_DOMAIN"
  MARKETS_SITE_ADDRESS="markets.$ROOT_DOMAIN"
  HTTP_PORT="80"
  HTTPS_PORT="443"
  MARKETS_HTTP_PORT="8089"
  HOME_HTTP_PORT="8090"
  AUTH_COOKIE_SECURE="true"
  AUTH_COOKIE_DOMAIN=".$ROOT_DOMAIN"
  MARKETS_ALLOWED_ORIGINS="https://markets.$ROOT_DOMAIN,https://$ROOT_DOMAIN,https://coffee.$ROOT_DOMAIN"
else
  APP_ENV="development"
  ROOT_DOMAIN="localhost"
  SITE_NAME="$(prompt "Display site name" "Personal Server")"
  HOME_SITE_ADDRESS=":8082"
  HOME_WWW_ADDRESS=":8083"
  HOME_CANONICAL_URL="http://localhost:8090"
  SITE_ADDRESS=":80"
  MARKETS_SITE_ADDRESS=":8081"
  HTTP_PORT="8088"
  HTTPS_PORT="8443"
  MARKETS_HTTP_PORT="8089"
  HOME_HTTP_PORT="8090"
  AUTH_COOKIE_SECURE="false"
  AUTH_COOKIE_DOMAIN=""
  MARKETS_ALLOWED_ORIGINS="http://localhost:5174,http://localhost:5175,http://localhost:8088,http://localhost:8089,http://127.0.0.1:8089,http://localhost:8090,http://127.0.0.1:8090"
fi

echo ""
echo "Select secret storage backend:"
echo "  1) Simple .env file (chmod 600 .env, standard docker compose up)"
echo "  2) Hardened SOPS + age -> RAM-only tmpfs (recommended for VPS)"
SECRET_MODE="$(prompt "Choice (1 or 2)" "$([[ "$APP_ENV" == "production" ]] && echo 2 || echo 1)")"

echo ""
ADMIN_USER="$(prompt "Initial superadmin username" "admin")"
ADMIN_PASS="$(prompt_secret "Initial superadmin password (leave blank to auto-generate)")"
if [[ -z "$ADMIN_PASS" ]]; then
  ADMIN_PASS="$(rand_pass)"
  ADMIN_PASS_GENERATED="true"
else
  ADMIN_PASS_GENERATED="false"
fi

echo ""
echo "Optional Market Data API keys (press Enter to skip — Binance crypto works key-free,"
echo "and Alpaca/OANDA can also be configured & hot-reloaded anytime in the Website Admin UI):"
ALPACA_API_KEY="$(prompt "Alpaca Paper/Market-Data API Key (optional)" "")"
ALPACA_API_SECRET=""
if [[ -n "$ALPACA_API_KEY" ]]; then
  ALPACA_API_SECRET="$(prompt_secret "Alpaca API Secret")"
fi
OANDA_ACCOUNT_ID="$(prompt "OANDA v20 Account ID (optional)" "")"
OANDA_API_TOKEN=""
if [[ -n "$OANDA_ACCOUNT_ID" ]]; then
  OANDA_API_TOKEN="$(prompt_secret "OANDA API Token")"
fi

# Generate strong isolated credentials
POSTGRES_PASSWORD="$(rand_pass)"
AUTH_DB_PASSWORD="$(rand_pass)"
MARKETS_DB_PASSWORD="$(rand_pass)"
AI_DB_PASSWORD="$(rand_pass)"
AUTH_ENCRYPTION_KEY="$(rand_hex 32)"
MARKETS_ENCRYPTION_KEY="$(rand_hex 32)"
COFFEE_DATABASE_URL="postgres://coffee:${POSTGRES_PASSWORD}@postgres:5432/coffee_telemetry?sslmode=disable"

# Backup existing .env if present
if [[ -f "$REPO_ROOT/.env" ]]; then
  BACKUP="$REPO_ROOT/.env.bak.$(date +%Y%m%d%H%M%S)"
  cp "$REPO_ROOT/.env" "$BACKUP"
  chmod 600 "$BACKUP"
  echo "[setup] Backed up existing .env -> $(basename "$BACKUP")"
fi

if [[ "$SECRET_MODE" == "2" ]]; then
  if ! command -v sops >/dev/null 2>&1 || ! command -v age-keygen >/dev/null 2>&1; then
    echo ""
    echo "[setup] ERROR: 'sops' and 'age-keygen' must be installed for Mode 2." >&2
    echo "[setup] Install age & sops (https://github.com/getsops/sops) or re-run with Mode 1." >&2
    exit 1
  fi

  DEFAULT_AGE_KEY="${SOPS_AGE_KEY_FILE:-$HOME/.config/sops/age/keys.txt}"
  AGE_KEY_PATH="$(prompt "Path to age private key file" "$DEFAULT_AGE_KEY")"
  mkdir -p "$(dirname "$AGE_KEY_PATH")"

  if [[ ! -f "$AGE_KEY_PATH" ]]; then
    umask 0077
    age-keygen -o "$AGE_KEY_PATH"
    chmod 600 "$AGE_KEY_PATH"
    echo "[setup] Generated new age private key at $AGE_KEY_PATH (BACK THIS UP OFFLINE!)."
  fi

  AGE_PUB="$(grep -oE 'age1[0-9a-z]+' "$AGE_KEY_PATH" | head -n 1)"
  if [[ -z "$AGE_PUB" ]]; then
    echo "[setup] ERROR: Could not extract age1... public key from $AGE_KEY_PATH" >&2
    exit 1
  fi

  cat > "$REPO_ROOT/.sops.yaml" <<EOF
creation_rules:
  - path_regex: \.enc\.(env|yaml|yml)$
    age: ${AGE_PUB}
EOF
  echo "[setup] Wrote .sops.yaml for recipient ${AGE_PUB}"

  TMP_SECRETS="$(mktemp)"
  chmod 600 "$TMP_SECRETS"
  trap 'rm -f "$TMP_SECRETS"' EXIT

  cat > "$TMP_SECRETS" <<EOF
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
AUTH_DB_PASSWORD=${AUTH_DB_PASSWORD}
MARKETS_DB_PASSWORD=${MARKETS_DB_PASSWORD}
AI_DB_PASSWORD=${AI_DB_PASSWORD}
COFFEE_DATABASE_URL=${COFFEE_DATABASE_URL}
AUTH_ADMIN_PASSWORD=${ADMIN_PASS}
AUTH_ENCRYPTION_KEY=${AUTH_ENCRYPTION_KEY}
MARKETS_ENCRYPTION_KEY=${MARKETS_ENCRYPTION_KEY}
ALPACA_API_KEY=${ALPACA_API_KEY}
ALPACA_API_SECRET=${ALPACA_API_SECRET}
OANDA_API_TOKEN=${OANDA_API_TOKEN}
OANDA_ACCOUNT_ID=${OANDA_ACCOUNT_ID}
EOF

  SOPS_AGE_KEY_FILE="$AGE_KEY_PATH" sops -e --input-type dotenv --output-type dotenv "$TMP_SECRETS" > "$REPO_ROOT/secrets.enc.env"
  rm -f "$TMP_SECRETS"
  echo "[setup] Encrypted secrets into secrets.enc.env (plaintext deleted)."

  # Write non-secret runtime configuration to .env
  umask 0077
  cat > "$REPO_ROOT/.env" <<EOF
# Non-secret runtime config (secrets live encrypted in secrets.enc.env via SOPS + age)
APP_ENV=${APP_ENV}
SITE_NAME=${SITE_NAME}
ROOT_DOMAIN=${ROOT_DOMAIN}
AUTH_TOTP_ISSUER=${SITE_NAME}

SITE_ADDRESS=${SITE_ADDRESS}
MARKETS_SITE_ADDRESS=${MARKETS_SITE_ADDRESS}
HOME_SITE_ADDRESS=${HOME_SITE_ADDRESS}
HOME_WWW_ADDRESS=${HOME_WWW_ADDRESS}
HOME_CANONICAL_URL=${HOME_CANONICAL_URL}
HTTP_PORT=${HTTP_PORT}
HTTPS_PORT=${HTTPS_PORT}
MARKETS_HTTP_PORT=${MARKETS_HTTP_PORT}
HOME_HTTP_PORT=${HOME_HTTP_PORT}

POSTGRES_DB=coffee_telemetry
POSTGRES_USER=coffee
AUTH_DB_NAME=momology_auth
AUTH_DB_USER=auth_app
AUTH_SERVICE_PORT=8082
AUTH_SERVICE_URL=http://auth-service:8082
MARKETS_DB_NAME=market_telemetry
MARKETS_DB_USER=markets_app
AI_DB_NAME=momology_ai
AI_DB_USER=ai_app
AI_GATEWAY_PORT=8085
AI_MAX_CONCURRENCY=2
AI_DEFAULT_GEMINI_DAILY_LIMIT=20
AI_DEFAULT_CODEX_DAILY_LIMIT=20
AI_REQUEST_TIMEOUT_MS=120000

AUTH_ADMIN_USERNAME=${ADMIN_USER}
AUTH_COOKIE_SECURE=${AUTH_COOKIE_SECURE}
AUTH_COOKIE_DOMAIN=${AUTH_COOKIE_DOMAIN}
AUTH_SESSION_TTL_DAYS=14
AUTH_REQUIRE_MFA_FOR_MARKETS=false

MARKETS_BACKEND_PORT=8081
MARKETS_ALLOWED_ORIGINS=${MARKETS_ALLOWED_ORIGINS}
MARKETS_MAX_WS_CONNS_PER_IP=10
MARKETS_COALESCE_INTERVAL_MS=75
ALPACA_DATA_FEED=iex
OANDA_ENV=practice
EOF
  chmod 600 "$REPO_ROOT/.env"

  echo ""
  echo "============================================================"
  echo "  Setup Complete (Hardened SOPS + age Mode)"
  echo "============================================================"
  echo "  Admin username : ${ADMIN_USER}"
  if [[ "$ADMIN_PASS_GENERATED" == "true" ]]; then
    echo "  Admin password : ${ADMIN_PASS}   (save this now!)"
  fi
  echo "  Start stack    : sudo SOPS_AGE_KEY_FILE=${AGE_KEY_PATH} ./infra/secrets/up.sh --build"
else
  umask 0077
  cat > "$REPO_ROOT/.env" <<EOF
# Generated by ./scripts/setup.sh (chmod 600 — never commit to Git!)
APP_ENV=${APP_ENV}
SITE_NAME=${SITE_NAME}
ROOT_DOMAIN=${ROOT_DOMAIN}
AUTH_TOTP_ISSUER=${SITE_NAME}

SITE_ADDRESS=${SITE_ADDRESS}
MARKETS_SITE_ADDRESS=${MARKETS_SITE_ADDRESS}
HOME_SITE_ADDRESS=${HOME_SITE_ADDRESS}
HOME_WWW_ADDRESS=${HOME_WWW_ADDRESS}
HOME_CANONICAL_URL=${HOME_CANONICAL_URL}
HTTP_PORT=${HTTP_PORT}
HTTPS_PORT=${HTTPS_PORT}
MARKETS_HTTP_PORT=${MARKETS_HTTP_PORT}
HOME_HTTP_PORT=${HOME_HTTP_PORT}

POSTGRES_DB=coffee_telemetry
POSTGRES_USER=coffee
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}

AUTH_DB_NAME=momology_auth
AUTH_DB_USER=auth_app
AUTH_DB_PASSWORD=${AUTH_DB_PASSWORD}
AUTH_SERVICE_PORT=8082
AUTH_SERVICE_URL=http://auth-service:8082

MARKETS_DB_NAME=market_telemetry
MARKETS_DB_USER=markets_app
MARKETS_DB_PASSWORD=${MARKETS_DB_PASSWORD}

AI_DB_NAME=momology_ai
AI_DB_USER=ai_app
AI_DB_PASSWORD=${AI_DB_PASSWORD}
AI_GATEWAY_PORT=8085
AI_MAX_CONCURRENCY=2
AI_DEFAULT_GEMINI_DAILY_LIMIT=20
AI_DEFAULT_CODEX_DAILY_LIMIT=20
AI_REQUEST_TIMEOUT_MS=120000

COFFEE_DATABASE_URL=${COFFEE_DATABASE_URL}

AUTH_ADMIN_USERNAME=${ADMIN_USER}
AUTH_ADMIN_PASSWORD=${ADMIN_PASS}
AUTH_COOKIE_SECURE=${AUTH_COOKIE_SECURE}
AUTH_COOKIE_DOMAIN=${AUTH_COOKIE_DOMAIN}
AUTH_SESSION_TTL_DAYS=14
AUTH_ENCRYPTION_KEY=${AUTH_ENCRYPTION_KEY}
AUTH_REQUIRE_MFA_FOR_MARKETS=false

MARKETS_BACKEND_PORT=8081
MARKETS_ENCRYPTION_KEY=${MARKETS_ENCRYPTION_KEY}
MARKETS_ALLOWED_ORIGINS=${MARKETS_ALLOWED_ORIGINS}
MARKETS_MAX_WS_CONNS_PER_IP=10
MARKETS_COALESCE_INTERVAL_MS=75

ALPACA_API_KEY=${ALPACA_API_KEY}
ALPACA_API_SECRET=${ALPACA_API_SECRET}
ALPACA_DATA_FEED=iex
OANDA_ENV=practice
OANDA_API_TOKEN=${OANDA_API_TOKEN}
OANDA_ACCOUNT_ID=${OANDA_ACCOUNT_ID}
EOF
  chmod 600 "$REPO_ROOT/.env"

  echo ""
  echo "============================================================"
  echo "  Setup Complete (Simple .env Mode)"
  echo "============================================================"
  echo "  Admin username : ${ADMIN_USER}"
  if [[ "$ADMIN_PASS_GENERATED" == "true" ]]; then
    echo "  Admin password : ${ADMIN_PASS}   (save this now!)"
  fi
  echo "  Start stack    : docker compose up -d --build"
fi

echo ""
echo "  Next: Open ${HOME_CANONICAL_URL}, sign in as ${ADMIN_USER}, and open"
echo "  Identity Portal -> Integrations to configure AI providers (Antigravity / Codex)"
echo "  and Market Data feeds (Alpaca / OANDA) right from the browser!"
