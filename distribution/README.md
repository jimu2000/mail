# Distribution (own build)

Based on dreamhunter2333/cloudflare_temp_email (MIT, see ../LICENSE and
NOTICE.md). This distribution adds: configurable brand, built-in
domain/sub-mail/history/body handling (upstream features, on by config),
Bark encrypted push + pluggable push (mbark, ntfy, Telegram Bot, PushPlus,
generic Webhook, ServerChan optional; seven channels, independently
switchable via PUSH_ENABLE_<CHANNEL> or Admin > Push settings
GET/PUT /admin/push/settings, POST /admin/push/test; secrets masked
server-side, PushPlus channel defaults to wechat), code/link extraction, GitHub/YouTube comment classification.

## Brand (configurable, no code change)
- Worker vars: `TITLE` (site name), `DEFAULT_LANG`, `DOMAINS`,
  `DEFAULT_DOMAINS` in `worker/wrangler.toml` (from `brand.example.toml`).
- Frontend: `VITE_API_BASE` in `frontend/.env` (empty = same origin).

## One-click deploy (Worker + Pages + D1)
```bash
cp distribution/brand.example.toml worker/wrangler.toml   # edit domains/title
bash scripts/deploy.sh          # D1 create+migrate, Worker deploy, Pages deploy
```
Secrets (never in toml/page/logs): `wrangler secret put BARK_URL BARK_ENC_KEY
MBARK_TOKEN NTFY_TOKEN PUSH_TELEGRAM_BOT_TOKEN PUSHPLUS_TOKEN PUSH_WEBHOOK_SECRET SERVERCHAN_SENDKEY
MAIL_WAKE_SECRET` as needed; only configured push channels run.
Push switches: `PUSH_ENABLE_BARK|MBARK|NTFY|TELEGRAM|PUSHPLUS|WEBHOOK|SERVERCHAN=false`,
dedup window `PUSH_DEDUP_SECONDS` (default 300).

## Auto release
Tag `dist-v*` triggers `.github/workflows/dist-release.yml`: tests,
builds Worker+frontend, publishes GitHub Release with dist tarball +
SHA256. Deploy stays manual (no production deploy from CI).

## Attribution
Upstream MIT © 2023 Dream Hunter; this distribution MIT © 2026 jimu2000.
See NOTICE.md. Contact: rrn@muse.ai
