#!/usr/bin/env bash
# One-click deploy: D1 (create+migrate) + Worker + Pages. Manual run only.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v wrangler >/dev/null || npm i -g wrangler
[ -f worker/wrangler.toml ] || { echo "copy distribution/brand.example.toml to worker/wrangler.toml first"; exit 1; }
DB_NAME=$(grep -oP 'database_name\s*=\s*"\K[^"]+' worker/wrangler.toml || echo temp-email-db)
wrangler d1 create "$DB_NAME" 2>/dev/null || true   # exists is fine; put id in wrangler.toml
wrangler d1 execute "$DB_NAME" --remote --file=db/schema.sql
for f in db/20*.sql; do wrangler d1 execute "$DB_NAME" --remote --file="$f" || true; done
(cd worker && npm install && npx wrangler deploy)
(cd frontend && npm install && npm run build)
wrangler pages deploy frontend/dist --project-name="${PAGES_PROJECT:-temp-email}"
echo "done. Set secrets: wrangler secret put BARK_URL (etc.) in worker/"
