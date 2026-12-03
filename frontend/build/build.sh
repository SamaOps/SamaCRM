#!/usr/bin/env bash
# Rebuild the CSS and stamp asset versions. Run from anywhere after editing index.html or js/*.js:
#   ./frontend/build/build.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
${TAILWIND:-npx --yes tailwindcss@3.4.19} -c frontend/build/tailwind.config.js -i frontend/build/input.css -o frontend/css/tailwind.css --minify
python3 frontend/build/stamp_assets.py
# Keep the root copies (older deploy layout) identical to frontend/
if [ -f index.html ]; then
  cp frontend/index.html index.html
  mkdir -p js css
  cp frontend/js/*.js js/
  cp frontend/css/*.css css/
fi
echo "Frontend assets rebuilt."
