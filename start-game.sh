#!/usr/bin/env sh
# ---------------------------------------------------------------------------
# STARFALL COVENANT — Linux / macOS launcher.
# The counterpart to START-GAME.bat. Run it from anywhere:
#     ./start-game.sh
# If it will not run, make it executable once:  chmod +x start-game.sh
# ---------------------------------------------------------------------------
set -e

# work from the folder this script lives in, whatever the current directory is
cd "$(dirname "$0")"

PORT="${PORT:-3000}"

if ! command -v node >/dev/null 2>&1; then
  echo
  echo "  Node.js is not installed."
  echo
  echo "  Zorin / Ubuntu / Debian — the version in apt is often too old, so:"
  echo "    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -"
  echo "    sudo apt install -y nodejs"
  echo
  echo "  Then run this script again."
  echo
  exit 1
fi

# the vendored WebSocket layer needs no packages, but it does need Node 18+
MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$MAJOR" -lt 18 ]; then
  echo
  echo "  Node $(node -v) is too old — this needs 18 or newer."
  echo "  Install a current release and run this script again."
  echo
  exit 1
fi

# open a browser once the server is actually listening, without blocking it
( sleep 1
  for opener in xdg-open open gio; do
    if command -v "$opener" >/dev/null 2>&1; then
      case "$opener" in
        gio) gio open "http://localhost:$PORT" >/dev/null 2>&1 || true ;;
        *)   "$opener" "http://localhost:$PORT" >/dev/null 2>&1 || true ;;
      esac
      break
    fi
  done
) &

# hand the terminal straight to the server so Ctrl-C stops it cleanly
exec node server/index.js
