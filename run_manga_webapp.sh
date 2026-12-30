#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
PORT="${PORT:-8787}"
URL="http://127.0.0.1:${PORT}"

# Termux niceties: wake-lock & shared Downloads folder
if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
  trap 'termux-wake-unlock >/dev/null 2>&1 || true' EXIT
fi
if [ -z "${MANGA_OUT:-}" ] && [ -d "$HOME/storage/downloads" ]; then
  export MANGA_OUT="$HOME/storage/downloads/Manga2PDF"
  mkdir -p "$MANGA_OUT"
fi

# Auto-install missing Python deps once
if ! python3 -c "import requests, PIL, pypdf" >/dev/null 2>&1; then
  echo "[Manga2PDF] Installing required packages..."
  python3 -m pip install --disable-pip-version-check -r requirements.txt
fi

if command -v xdg-open >/dev/null 2>&1; then
  (sleep 1.2 && xdg-open "$URL" >/dev/null 2>&1) &
elif command -v termux-open-url >/dev/null 2>&1; then
  (sleep 1.2 && termux-open-url "$URL" >/dev/null 2>&1) &
fi

echo "Opening $URL"
exec python3 manga_webapp.py "$@"
