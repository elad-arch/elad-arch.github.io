#!/usr/bin/env bash
# Pulls the latest version from GitHub and restarts the app. .env and the Tailscale identity are kept.
set -euo pipefail
cd "$(dirname "$0")"
git pull --ff-only
docker compose up -d --build
docker compose ps
echo "Mazpen updated: $(grep -o "'[0-9.]*'" ../version.js)"
