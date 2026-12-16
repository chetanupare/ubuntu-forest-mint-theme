#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_UUID="forest-mint@shalina.local"
EXT_SRC="$ROOT_DIR/extension/$EXT_UUID"
OUT_DIR="$ROOT_DIR/dist"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

mkdir -p "$OUT_DIR" "$STAGE_DIR/assets"
cp "$EXT_SRC/metadata.json" "$EXT_SRC/stylesheet.css" "$EXT_SRC/"*.js "$STAGE_DIR/"
cp "$ROOT_DIR/assets/"*.svg "$STAGE_DIR/assets/"
cp "$ROOT_DIR/assets/"*.png "$STAGE_DIR/assets/" 2>/dev/null || true

OUT_ZIP="$OUT_DIR/${EXT_UUID}.shell-extension.zip"
rm -f "$OUT_ZIP"
(cd "$STAGE_DIR" && zip -qr "$OUT_ZIP" .)
echo "Packaged: $OUT_ZIP ($(du -h "$OUT_ZIP" | cut -f1))"
