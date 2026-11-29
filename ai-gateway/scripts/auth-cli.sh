#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# One-Time Interactive CLI Authentication Helper for ai-gateway
#
# Credentials are stored inside the host-mounted `./data/ai-auth/` directory
# (owned by UID 1000 / `node`), persisted across container rebuilds:
#   - Antigravity CLI (`agy`): GNOME Keyring under `/var/lib/ai-auth/antigravity/.local/share/keyrings`
#   - Codex CLI (`codex`):     `/var/lib/ai-auth/codex/auth.json`
#
# Usage:
#   ./ai-gateway/scripts/auth-cli.sh agy      # Login with Google AI Pro via Antigravity CLI
#   ./ai-gateway/scripts/auth-cli.sh codex    # Login with ChatGPT Plus via Codex CLI
#   ./ai-gateway/scripts/auth-cli.sh status   # Check auth state, keyring & models
# =============================================================================

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TARGET="${1:-}"

cd "$REPO_ROOT"

compose_cmd() {
  if [[ -f "$REPO_ROOT/compose.secrets.yaml" ]]; then
    docker compose -f docker-compose.yml -f compose.secrets.yaml "$@"
  else
    docker compose -f docker-compose.yml "$@"
  fi
}

case "$TARGET" in
  agy|antigravity|gemini)
    echo "[ai-auth] Starting Antigravity CLI (agy) remote SSH OAuth login inside ai-gateway..."
    echo "[ai-auth] 1. Copy the Google OAuth URL printed below into your local browser."
    echo "[ai-auth] 2. Sign in with your Google AI Pro account and copy the authorization code."
    echo "[ai-auth] 3. Paste the code back here; once the CLI prompt appears, type /exit (or Ctrl+D)."
    echo ""
    compose_cmd exec -it \
      -e HOME=/var/lib/ai-auth/antigravity \
      -e XDG_DATA_HOME=/var/lib/ai-auth/antigravity/.local/share \
      -e XDG_CACHE_HOME=/var/lib/ai-auth/antigravity/.cache \
      -e DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/agy-dbus.sock \
      -e AGY_CLI_DISABLE_AUTO_UPDATE=true \
      -e SSH_CONNECTION=1 \
      -e BROWSER=false \
      -e NO_BROWSER=1 \
      ai-gateway sh -c 'mkdir -p "$HOME/.local/share/keyrings" "$HOME/.cache" "$HOME/.gemini/antigravity-cli" && exec agy'
    ;;
  codex)
    echo "[ai-auth] Starting Codex CLI device-code login inside ai-gateway..."
    echo "[ai-auth] Follow the verification URL & code with your ChatGPT Plus account."
    compose_cmd exec -it \
      -e HOME=/var/lib/ai-auth/codex \
      -e CODEX_HOME=/var/lib/ai-auth/codex \
      ai-gateway codex login --device-auth
    ;;
  status)
    echo "[ai-auth] Checking CLI binaries, keyring, and persisted credentials inside ai-gateway:"
    compose_cmd exec -T ai-gateway sh -c '
      echo "--- Antigravity CLI (agy) ---"
      agy --version || echo "agy binary missing"
      if command -v gemini >/dev/null 2>&1; then
        echo "WARNING: legacy gemini CLI binary is still present at $(command -v gemini)"
      else
        echo "Legacy gemini CLI binary: removed (OK)"
      fi
      if [ -S /tmp/agy-dbus.sock ]; then
        echo "D-Bus keyring socket: active (/tmp/agy-dbus.sock)"
      else
        echo "WARNING: D-Bus keyring socket missing (/tmp/agy-dbus.sock)"
      fi
      ls -la /var/lib/ai-auth/antigravity/.local/share/keyrings 2>/dev/null || echo "(no keyrings dir yet)"
      ls -la /var/lib/ai-auth/antigravity/.gemini/antigravity-cli 2>/dev/null || echo "(no antigravity-cli config yet)"
      echo "--- Antigravity CLI models (first 10) ---"
      HOME=/var/lib/ai-auth/antigravity \
      XDG_DATA_HOME=/var/lib/ai-auth/antigravity/.local/share \
      XDG_CACHE_HOME=/var/lib/ai-auth/antigravity/.cache \
      DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/agy-dbus.sock \
      AGY_CLI_DISABLE_AUTO_UPDATE=true \
        agy models 2>&1 | head -n 10 || true
      echo ""
      echo "--- Codex CLI ---"
      codex --version || echo "codex binary missing"
      ls -la /var/lib/ai-auth/codex 2>/dev/null || echo "(no codex dir yet)"
    '
    ;;
  *)
    echo "Usage: $0 {agy|codex|status}" >&2
    exit 1
    ;;
esac
