#!/usr/bin/env bash
# Arma el zip para repartir la extensión (sin pruebas ni archivos de desarrollo).
set -euo pipefail
cd "$(dirname "$0")"
version=$(node -p "require('./manifest.json').version")
mkdir -p dist
out="dist/weare-eventos-ga4-v${version}.zip"
rm -f "$out"
tmp=$(mktemp -d)
cp -r manifest.json background.js journey.js inject.js bridge.js config.js panel.html panel.css panel.js lib icons "$tmp/"
# GOOGLE_CLIENT_ID=xxx.apps.googleusercontent.com ./build-zip.sh deja la conexión con Google lista.
if [ -n "${GOOGLE_CLIENT_ID:-}" ]; then
  sed -i "s|GOOGLE_CLIENT_ID = ''|GOOGLE_CLIENT_ID = '${GOOGLE_CLIENT_ID}'|" "$tmp/config.js"
fi
(cd "$tmp" && zip -qr "$OLDPWD/$out" .)
rm -rf "$tmp"
echo "$out"
