-- Mail distribution P1-P3. FTS5: if target D1 lacks it, migration of the
-- virtual table fails alone; search falls back to LIKE (see core.ts).
CREATE VIRTUAL TABLE IF NOT EXISTS mails_fts USING fts5(subject, from_addr, body_text);
CREATE TABLE IF NOT EXISTS share_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT, mail_id INTEGER NOT NULL,
  address TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL,
  password_hash TEXT, expires_at DATETIME NOT NULL,
  max_views INTEGER NOT NULL DEFAULT 10, view_count INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0, created_by TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS domains (
  domain TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0, catch_all INTEGER NOT NULL DEFAULT 0,
  max_addresses INTEGER NOT NULL DEFAULT 0, allow_subdomain INTEGER NOT NULL DEFAULT 0,
  mx_verified INTEGER NOT NULL DEFAULT 0, dkim_status TEXT,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
  address_id INTEGER, channel TEXT NOT NULL, filter_json TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS push_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT, kind TEXT,
  dedup_key TEXT, status TEXT, ts DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS attachment_meta (
  id INTEGER PRIMARY KEY AUTOINCREMENT, mail_id INTEGER NOT NULL,
  filename TEXT, mime_type TEXT, size INTEGER, r2_key TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_share_mail ON share_links(mail_id);
CREATE INDEX IF NOT EXISTS idx_push_sub_user ON push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_att_meta_mail ON attachment_meta(mail_id);
