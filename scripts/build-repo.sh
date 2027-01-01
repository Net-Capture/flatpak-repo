#!/usr/bin/env bash
# Builds Napture with flatpak-builder and exports it into the signed OSTree repo
# served at https://flatpak.napture.xyz/repo/.
#
#   ./scripts/build-repo.sh
#   BROWSER_DIR=/path/to/browser ./scripts/build-repo.sh
#   ARCH=aarch64 ./scripts/build-repo.sh    # on an arm64 builder
#
# The app source is read from ../browser by default. The signer must already
# exist; run scripts/init-signing-key.sh once.
set -euo pipefail
source "$(dirname -- "$0")/lib.sh"

BROWSER_DIR="${BROWSER_DIR:-$REPO_ROOT/../browser}"
BROWSER_DIR="$(cd -- "$BROWSER_DIR" && pwd)"
MANIFEST="$BROWSER_DIR/flatpak/xyz.napture.Napture.yml"

require_cmd flatpak "Install Flatpak first."
require_cmd flatpak-builder "Install flatpak-builder first (for example: sudo dnf install flatpak-builder)."
require_cmd gpg "Install GnuPG first."
require_cmd node "Install Node.js to read the browser version."
require_cmd base64 "Install coreutils first."

[ -f "$MANIFEST" ] || die "Flatpak manifest not found at $MANIFEST"
[ -f "$BROWSER_DIR/package.json" ] || die "browser package.json not found at $BROWSER_DIR"

ARCH="${ARCH:-$(flatpak --default-arch)}"
VERSION="$(node -p "require(process.argv[1]).version" "$BROWSER_DIR/package.json")"

load_key
mkdir -p "$REPO_DIR" "$BUILD_DIR" "$PUBLIC_DIR" "$REPO_ROOT/.flatpak-builder"
export_public_key

printf 'Building xyz.napture.Napture %s for %s (branch stable)...\n' "$VERSION" "$ARCH"
flatpak-builder \
  --force-clean \
  --arch="$ARCH" \
  --repo="$REPO_DIR" \
  --default-branch=stable \
  --gpg-sign="$KEY_ID" \
  --gpg-homedir="$GNUPGHOME" \
  --state-dir="$REPO_ROOT/.flatpak-builder" \
  --subject="Napture $VERSION" \
  "$BUILD_DIR" \
  "$MANIFEST"

printf 'Updating repository metadata...\n'
flatpak build-update-repo \
  --prune \
  --gpg-sign="$KEY_ID" \
  --gpg-homedir="$GNUPGHOME" \
  --title="Napture" \
  --comment="Official Flatpak builds of Napture" \
  --description="Official Flatpak builds of the Napture web browser." \
  --homepage="https://napture.xyz/" \
  --icon="https://napture.xyz/assets/logo.png" \
  --default-branch=stable \
  --gpg-import="$PUBLIC_DIR/napture.gpg" \
  "$REPO_DIR"

write_flatpakrepo

printf '\nRepository updated: %s\n' "$REPO_DIR"
printf 'Ref: app/xyz.napture.Napture/%s/stable\n' "$ARCH"
printf 'Test locally with:\n'
printf '  ./scripts/serve-local.sh\n'
printf '  flatpak remote-add --user --if-not-exists napture http://127.0.0.1:8792/napture.flatpakrepo\n'
printf '  flatpak install --user napture xyz.napture.Napture\n'
