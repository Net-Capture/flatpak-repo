#!/usr/bin/env bash
# Creates the GPG key that signs the Napture Flatpak repo and writes the public
# key plus napture.flatpakrepo. Run once per deployment; keep keys/ private and
# backed up. Set FLATPAK_GPG_HOMEDIR and FLATPAK_GPG_KEY to use your own key.
set -euo pipefail
source "$(dirname -- "$0")/lib.sh"

require_cmd gpg "Install GnuPG first."
require_cmd base64 "Install coreutils first."

if [ -n "${FLATPAK_GPG_KEY:-}" ]; then
  load_key
  export_public_key
  write_flatpakrepo
  printf 'Using existing signing key %s\n' "$KEY_ID"
  exit 0
fi

mkdir -p "$GNUPGHOME" "$REPO_ROOT/keys"
chmod 700 "$GNUPGHOME" "$REPO_ROOT/keys"

if [ -s "$KEY_ID_FILE" ] && gpg --batch --homedir "$GNUPGHOME" \
  --list-secret-keys "$(tr -d '[:space:]' < "$KEY_ID_FILE")" >/dev/null 2>&1; then
  printf 'Signing key already exists.\n'
else
  gpg --batch --homedir "$GNUPGHOME" --generate-key <<'EOF'
Key-Type: RSA
Key-Length: 4096
Key-Usage: sign
Name-Real: Napture Flatpak Signing
Name-Email: flatpak@napture.xyz
Expire-Date: 0
%no-protection
%commit
EOF
  key_id="$(gpg --batch --homedir "$GNUPGHOME" --with-colons --list-secret-keys \
    | awk -F: '$1 == "fpr" { print $10; exit }')"
  [ -n "$key_id" ] || die "GPG did not create a signing key"
  printf '%s\n' "$key_id" > "$KEY_ID_FILE"
fi

load_key
export_public_key
write_flatpakrepo

printf 'Signing key %s is ready.\n' "$KEY_ID"
printf 'Public files: public/napture.gpg and public/napture.flatpakrepo\n'
printf 'Back up %s now and keep it private.\n' "$REPO_ROOT/keys"
