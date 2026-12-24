#!/usr/bin/env bash
# mail 一键安装 / One-click install
# 自动建 D1 + 迁移 + 绑域名配置 + 设 Secret + 构建前端 + 部署 Worker(+Pages)
# 用法: bash install.sh   (交互式; 也可用环境变量免交互)
#   MAIL_DOMAIN=example.com ADMIN_PASSWORD=xxx bash install.sh
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m错误:\033[0m %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null || die "需要 Node.js >= 18: https://nodejs.org"
command -v npm  >/dev/null || die "需要 npm"
if ! command -v wrangler >/dev/null; then
  say "安装 wrangler..."
  npm i -g wrangler
fi

# 登录 Cloudflare (已登录则跳过)
if ! wrangler whoami >/dev/null 2>&1; then
  say "登录 Cloudflare (浏览器授权)..."
  wrangler login
fi

# ---- 配置收集 ----
DOMAIN="${MAIL_DOMAIN:-}"
if [ -z "$DOMAIN" ]; then
  read -rp "收信域名 (已托管在 Cloudflare, 如 example.com): " DOMAIN
fi
[ -n "$DOMAIN" ] || die "域名不能为空"
TITLE="${MAIL_TITLE:-Mail}"
WORKER_NAME="${WORKER_NAME:-mail}"
DB_NAME="${DB_NAME:-mail-db}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-}"
if [ -z "$ADMIN_PASSWORD" ]; then
  ADMIN_PASSWORD="$(head -c 18 /dev/urandom | base64 | tr -d '/+=' | head -c 24)"
  GENERATED_PW=1
fi
JWT_SECRET="${JWT_SECRET:-$(head -c 32 /dev/urandom | base64 | tr -d '/+=' | head -c 43)}"

# ---- 建 D1 ----
say "创建 D1 数据库 $DB_NAME (已存在则复用)..."
DB_ID=""
if OUT="$(wrangler d1 create "$DB_NAME" 2>&1)"; then
  DB_ID="$(printf '%s' "$OUT" | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1 || true)"
fi
if [ -z "$DB_ID" ]; then
  DB_ID="$(wrangler d1 list --json 2>/dev/null | node -e "
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
  const a=JSON.parse(s);const hit=a.find(x=>x.name==='$DB_NAME');
  if(hit)process.stdout.write(hit.uuid||hit.id||'');});" || true)"
fi
[ -n "$DB_ID" ] || die "拿不到 D1 database_id, 请手动 wrangler d1 list 核对"
say "D1 id: $DB_ID"

# ---- 生成 wrangler.toml (不覆盖已有真实配置则备份) ----
if [ -f worker/wrangler.toml ] && [ "${FORCE_CONFIG:-}" != "1" ]; then
  cp worker/wrangler.toml "worker/wrangler.toml.bak.$(date +%s)"
  say "已有 worker/wrangler.toml 已备份"
fi
cat > worker/wrangler.toml <<EOF
name = "$WORKER_NAME"
main = "src/worker.ts"
compatibility_date = "2025-04-01"
compatibility_flags = [ "nodejs_compat" ]
keep_vars = true
workers_dev = true

[assets]
directory = "../frontend/dist/"
binding = "ASSETS"
run_worker_first = true

[triggers]
crons = [ "0 0 * * *" ]

[vars]
DEFAULT_LANG = "zh"
TITLE = "$TITLE"
PREFIX = ""
ADMIN_PASSWORDS = ["$ADMIN_PASSWORD"]
DEFAULT_DOMAINS = ["$DOMAIN"]
DOMAINS = ["$DOMAIN"]
JWT_SECRET = "$JWT_SECRET"
BLACK_LIST = ""
ENABLE_USER_CREATE_EMAIL = true
ENABLE_USER_DELETE_EMAIL = true
ENABLE_AUTO_REPLY = false
ENABLE_AI_EMAIL_EXTRACT = true
AI_EXTRACT_MODE = "local"
ENABLE_CHECK_JUNK_MAIL = true
JUNK_MAIL_CHECK_LIST = ["dmarc"]
JUNK_MAIL_FORCE_PASS_LIST = []

[[d1_databases]]
binding = "DB"
database_name = "$DB_NAME"
database_id = "$DB_ID"
EOF
chmod 600 worker/wrangler.toml
say "worker/wrangler.toml 已生成 (600, 含管理员密码/JWT, 勿提交仓库)"

# ---- 迁移 ----
say "初始化数据库 schema + 迁移..."
wrangler d1 execute "$DB_NAME" --remote --file=db/schema.sql >/dev/null
for f in db/20*.sql; do
  wrangler d1 execute "$DB_NAME" --remote --file="$f" >/dev/null 2>&1 || true
done

# ---- 构建 + 部署 ----
say "构建前端..."
(cd frontend && npm install --no-audit --no-fund >/dev/null && npm run build >/dev/null)
say "部署 Worker..."
(cd worker && npm install --no-audit --no-fund >/dev/null && npx wrangler deploy)

# ---- 可选 Secret (推送等, 回车跳过) ----
if [ -t 0 ] && [ "${SKIP_SECRETS:-}" != "1" ]; then
  for KEY in BARK_URL BARK_ENC_KEY; do
    read -rp "可选 Secret $KEY (回车跳过): " VAL || VAL=""
    if [ -n "${VAL:-}" ]; then
      printf '%s' "$VAL" | (cd worker && npx wrangler secret put "$KEY" >/dev/null)
      say "$KEY 已设置"
    fi
  done
fi

# ---- 可选 Pages ----
if [ "${DEPLOY_PAGES:-}" = "1" ]; then
  say "部署 Pages..."
  wrangler pages deploy frontend/dist --project-name="${PAGES_PROJECT:-mail}" || true
fi

say "完成!"
echo "  Worker:  https://$WORKER_NAME.<你的workers.dev子域>.workers.dev  (见上方 wrangler 输出)"
echo "  管理员:  打开站点 -> 菜单 -> 管理员 -> 输入管理员密码"
if [ "${GENERATED_PW:-}" = "1" ]; then
  echo "  管理员密码 (自动生成, 请保存): $ADMIN_PASSWORD"
fi
echo "  收信:    Cloudflare 控制台 -> 域名 $DOMAIN -> Email Routing -> Catch-all -> 发送到 Worker: $WORKER_NAME"
echo "           (MX 记录由 Email Routing 自动添加; 这一步需在控制台点一次启用)"
