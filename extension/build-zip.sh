#!/usr/bin/env bash
# Arma el zip para repartir la extensión (sin pruebas ni archivos de desarrollo).
set -euo pipefail
cd "$(dirname "$0")"
version=$(node -p "require('./manifest.json').version")
mkdir -p dist
out="dist/weare-eventos-ga4-v${version}.zip"
rm -f "$out"
zip -qr "$out" manifest.json background.js journey.js inject.js bridge.js panel.html panel.css panel.js lib icons
echo "$out"
