#!/usr/bin/env bash
# Build the supported Linux CLI (veritasvpn) into src-tauri/resources/bin/
# for packaging into .deb and AppImage. Never builds the legacy clients/cli.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$ROOT/../.." && pwd)"
OUT="$ROOT/src-tauri/resources/bin/veritasvpn"
mkdir -p "$(dirname "$OUT")"
cargo build --release --manifest-path "$REPO/clients/linux-cli/Cargo.toml"
cp "$REPO/clients/linux-cli/target/release/veritasvpn" "$OUT"
chmod 755 "$OUT"
echo "Staged $OUT"
