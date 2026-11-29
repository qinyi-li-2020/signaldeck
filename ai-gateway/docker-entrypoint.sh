#!/usr/bin/env bash
set -euo pipefail

# Bootstrap a container-local D-Bus session bus and unlocked GNOME Keyring daemon
# backed by the persistent bind-mounted Antigravity home directory so `agy` OAuth
# credentials survive container restarts and are shared between `ai-gateway` and
# interactive `docker compose exec` login sessions (`auth-cli.sh`).

AGY_HOME="${AI_AUTH_DIR:-/var/lib/ai-auth}/antigravity"
DBUS_SOCK="/tmp/agy-dbus.sock"

mkdir -p "$AGY_HOME/.local/share/keyrings" "$AGY_HOME/.cache" "$AGY_HOME/.gemini/antigravity-cli"
chmod 0700 "$AGY_HOME" "$AGY_HOME/.local/share/keyrings" 2>/dev/null || true

rm -f "$DBUS_SOCK"
dbus-daemon --session --address="unix:path=$DBUS_SOCK" --nofork --nopidfile >/dev/null 2>&1 &

for _ in $(seq 1 20); do
  [[ -S "$DBUS_SOCK" ]] && break
  sleep 0.1
done

export DBUS_SESSION_BUS_ADDRESS="unix:path=$DBUS_SOCK"
export AGY_CLI_DISABLE_AUTO_UPDATE="true"

# Start and unlock the secrets keyring with a blank password so headless `agy`
# can store and read OAuth tokens without graphical prompts.
HOME="$AGY_HOME" \
XDG_DATA_HOME="$AGY_HOME/.local/share" \
XDG_CACHE_HOME="$AGY_HOME/.cache" \
DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  bash -c 'printf "\n" | gnome-keyring-daemon --daemonize --replace --unlock --components=secrets >/dev/null 2>&1' || true

exec "$@"
