#!/bin/bash
# NewsGrid installer for macOS: downloads the latest release for this Mac (Apple
# silicon or Intel), puts it in /Applications (or ~/Applications if that isn't
# writable; no password needed) and starts it.
#   curl -fsSL https://raw.githubusercontent.com/vanbaalon/NewsGridAppPrototype/main/scripts/install-mac.sh | bash
set -euo pipefail
REPO="vanbaalon/NewsGridAppPrototype"
ARCH="$(uname -m)"; [ "$ARCH" = "arm64" ] || ARCH="x64"
URL="https://github.com/$REPO/releases/latest/download/NewsGrid-mac-$ARCH.zip"

DEST="/Applications"
[ -w "$DEST" ] || DEST="$HOME/Applications"
mkdir -p "$DEST"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "Downloading NewsGrid ($ARCH)…"
curl -fL --progress-bar "$URL" -o "$TMP/NewsGrid.zip"
ditto -x -k "$TMP/NewsGrid.zip" "$TMP/app"

osascript -e 'tell application "NewsGrid" to quit' >/dev/null 2>&1 || true
sleep 1
rm -rf "$DEST/NewsGrid.app"
mv "$TMP/app/NewsGrid.app" "$DEST/NewsGrid.app"
# The download came through curl, so macOS has not marked it; clear the flag anyway
# in case the zip was fetched another way.
xattr -dr com.apple.quarantine "$DEST/NewsGrid.app" 2>/dev/null || true

echo "Installed: $DEST/NewsGrid.app"
open "$DEST/NewsGrid.app"
