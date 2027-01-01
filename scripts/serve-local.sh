#!/usr/bin/env bash
# Serves public/ and repo/ on http://127.0.0.1:8792 for a local Flatpak test.
# Usage: sudo dnf install nginx / use any static server; or just run the Docker
# Compose stack. This helper needs Python 3 (python3 -m http.server) and builds
# a temporary root that maps /repo/ to repo/ and everything else to public/.
set -euo pipefail
source "$(dirname -- "$0")/lib.sh"

require_cmd python3 "Install Python 3 to use the local test server."
[ -d "$REPO_DIR" ] || die "no repo yet at $REPO_DIR. Run scripts/build-repo.sh first."

PORT="${PORT:-8792}"
SERVE_ROOT="$(mktemp -d)"
trap 'rm -rf "$SERVE_ROOT"' EXIT

cp -a "$PUBLIC_DIR"/. "$SERVE_ROOT"/
ln -s "$REPO_DIR" "$SERVE_ROOT/repo"

printf 'Serving %s on http://127.0.0.1:%s (Ctrl+C to stop)\n' "$REPO_DIR" "$PORT"
exec python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$SERVE_ROOT"
