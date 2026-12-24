import { Context } from "hono";
import { parseSearch, buildSearch, sha256Hex, newShareToken, shareUsable,
  validDomain, attachmentDisposition, attachmentContentDisposition,
  sanitizeMimeType, parseAttachmentIndex, clampFiniteInt,
  hashSharePassword, sharePasswordCandidate, MAX_ATTACHMENT_BYTES,
  SHARE_DEFAULT_TTL_DAYS, SHARE_DEFAULT_MAX_VIEWS,
  SHARE_MAX_PASSWORD_LENGTH } from "./core";
import { commonParseMail } from "../utils/mail_parser";
import { resolveRawEmailRow } from "../gzip";
import { getJsonSetting, saveSetting } from "../utils";
import { timingSafeEqualStrings } from "../utils/crypto";
import { CONSTANTS } from "../constants";
import { dispatchPush, enabledChannels } from "../push";
import { normalizeDistributionSettings,
  publicDistributionSettings } from "./settings";
import { maskSettings, mergeSettings, settingsToEnv, CHANNELS,
  pushSettingsView, normalizePushPut,
  normalizeSubscriptions } from "../push/settings";

type C = Context<HonoCustomType>;
async function search(c: C, scopeSql: string, scopeParams: unknown[]) {
  const p = parseSearch(c.req.query() as Record<string, string>);
  // FTS5 probe on D1; fallback LIKE
  let useFts = false;
  if (p.q) { try { await c.env.DB.prepare(
    "SELECT rowid FROM mails_fts LIMIT 1").first(); useFts = true; } catch { useFts = false; } }
  const { sql, params } = buildSearch(p, scopeSql, scopeParams, useFts);
  const { results } = await c.env.DB.prepare(sql).bind(...params).all();
  const rows = results as { id: number }[];
  return c.json({ results: rows, fts: useFts,
    nextCursor: rows.length === p.limit ? rows[rows.length - 1].id : null });
}
export const searchAddress = (c: C) => {
  const { address } = c.get("jwtPayload");
  return search(c, "rm.address = ?", [address]); };
export const searchUser = (c: C) => {
  const { user_id } = c.get("userPayload");
  return search(c, "rm.address IN (SELECT a.name FROM users_address ua JOIN address a ON a.id=ua.address_id WHERE ua.user_id=?)", [user_id]); };
export const searchAdmin = (c: C) => search(c, "", []);

// Attachment metadata + R2 preview/download (address-scoped)
async function ownedMail(c: C, mailId: string) {
  const { address } = c.get("jwtPayload");
  const row = await c.env.DB.prepare(
    "SELECT * FROM raw_mails WHERE id=? AND address=?").bind(mailId, address).first();
  return row ? resolveRawEmailRow(c.env.DB, row as never) : null;
}
export async function loadDistributionSettings(c: C) {
  return normalizeDistributionSettings(
    await getJsonSetting(c, CONSTANTS.DISTRIBUTION_SETTINGS_KEY));
}
export const getDistributionSettings = async (c: C) =>
  c.json(await loadDistributionSettings(c));
export const getPublicDistributionSettings = async (c: C) =>
  c.json(publicDistributionSettings(await loadDistributionSettings(c)));
export async function putDistributionSettings(c: C) {
  const settings = normalizeDistributionSettings(await c.req.json());
  await saveSetting(c, CONSTANTS.DISTRIBUTION_SETTINGS_KEY,
    JSON.stringify(settings));
  // Retention rides the existing scheduled auto-cleanup for mails.
  const cleanup = (await getJsonSetting(c, CONSTANTS.AUTO_CLEANUP_KEY)) || {};
  cleanup.enableMailsAutoCleanup = settings.retentionDays > 0;
  if (settings.retentionDays > 0)
    cleanup.cleanMailsDays = settings.retentionDays;
  await saveSetting(c, CONSTANTS.AUTO_CLEANUP_KEY, JSON.stringify(cleanup));
  return c.json({ success: true, settings });
}
export async function attachmentMeta(c: C) {
  if (!(await loadDistributionSettings(c)).attachmentsEnabled)
    return c.json({ error: "attachments disabled" }, 403);
  const row = await ownedMail(c, c.req.param("mail_id") || "") as { raw?: string } | null;
  if (!row) return c.json({ error: "not found" }, 404);
  const parsed = row.raw ? await commonParseMail({ rawEmail: row.raw }) : null;
  return c.json({ attachments: (parsed?.attachments ?? []).map((a) => {
    const at = a as unknown as { filename?: string; mimeType?: string; content?: { length: number } };
    return { filename: at.filename, mimeType: sanitizeMimeType(at.mimeType),
      size: at.content?.length ?? 0,
      disposition: attachmentDisposition(at.mimeType || "") }; }) });
}
export async function attachmentPreview(c: C) {
  if (!(await loadDistributionSettings(c)).attachmentsEnabled)
    return c.json({ error: "attachments disabled" }, 403);
  const row = await ownedMail(c, c.req.param("mail_id") || "") as { raw?: string } | null;
  if (!row) return c.json({ error: "not found" }, 404);
  const idx = parseAttachmentIndex(c.req.param("att_id"));
  if (idx === null) return c.json({ error: "not found" }, 404);
  const parsed = row.raw ? await commonParseMail({ rawEmail: row.raw }) : null;
  const at = (parsed?.attachments ?? [])[idx] as
    { filename?: string; mimeType?: string; content?: Uint8Array } | undefined;
  if (!at?.content) return c.json({ error: "not found" }, 404);
  if (at.content.length > MAX_ATTACHMENT_BYTES)
    return c.json({ error: "too large" }, 413);
  // R2 private bucket copy when bound (audit via push_log-style row skipped)
  const r2 = (c.env as Record<string, unknown>).ATTACHMENTS_R2 as
    { put(k: string, v: Uint8Array): Promise<unknown> } | undefined;
  if (r2) await r2.put(`mail/${c.req.param("mail_id")}/${idx}`, at.content);
  return new Response(at.content as BodyInit, { headers: {
    "Content-Type": sanitizeMimeType(at.mimeType),
    "Content-Disposition": attachmentContentDisposition(
      at.mimeType || "", at.filename),
    "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer" } });
}

// Share links: token hashed, default 7d/10 views, revocable, optional password
export async function createShare(c: C) {
  const distSettings = await loadDistributionSettings(c);
  if (!distSettings.share.enabled)
    return c.json({ error: "share disabled" }, 403);
  const { address } = c.get("jwtPayload");
  const mailId = c.req.param("mail_id");
  const row = await c.env.DB.prepare(
    "SELECT id FROM raw_mails WHERE id=? AND address=?").bind(mailId, address).first();
  if (!row) return c.json({ error: "not found" }, 404);
  const parsedBody = await c.req.json().catch(() => ({})) as unknown;
  const body = (parsedBody && typeof parsedBody === "object"
    && !Array.isArray(parsedBody) ? parsedBody : {}) as
    { expiresDays?: unknown; maxViews?: unknown; password?: unknown };
  if (body.password !== undefined && body.password !== null
      && body.password !== ""
      && (typeof body.password !== "string"
        || body.password.length > SHARE_MAX_PASSWORD_LENGTH))
    return c.json({ error: "invalid password" }, 400);
  const token = newShareToken();
  if (distSettings.share.requirePassword
      && !(typeof body.password === "string" && body.password))
    return c.json({ error: "password required" }, 400);
  const days = clampFiniteInt(body.expiresDays,
    distSettings.share.defaultDays, 1, 90);
  const views = clampFiniteInt(body.maxViews,
    distSettings.share.defaultMaxViews, 1, 1000);
  const expires = new Date(Date.now() + days * 86400000).toISOString();
  await c.env.DB.prepare(
    "INSERT INTO share_links (mail_id,address,token_hash,password_hash,expires_at,max_views,created_by) VALUES (?,?,?,?,?,?,?)"
  ).bind(mailId, address, await sha256Hex(token),
    typeof body.password === "string" && body.password
      ? await hashSharePassword(body.password) : null,
    expires, views, address).run();
  return c.json({ url: `/open_api/share/${token}`, expiresAt: expires, maxViews: views });
}
export async function revokeShare(c: C) {
  const { address } = c.get("jwtPayload");
  await c.env.DB.prepare(
    "UPDATE share_links SET revoked=1 WHERE id=? AND address=?"
  ).bind(c.req.param("id"), address).run();
  return c.json({ success: true });
}
export async function openShare(c: C) {
  const hash = await sha256Hex(c.req.param("token") || "");
  const row = await c.env.DB.prepare(
    "SELECT * FROM share_links WHERE token_hash=?").bind(hash).first() as
    { id: number; mail_id: number; password_hash?: string; expires_at: string;
      max_views: number; view_count: number; revoked: number } | null;
  if (!row || !shareUsable(row)) return c.json({ error: "gone" }, 410);
  if (row.password_hash) {
    const pw = c.req.header("x-share-password") || "";
    const candidate = pw.length <= SHARE_MAX_PASSWORD_LENGTH
      ? await sharePasswordCandidate(pw, row.password_hash) : null;
    if (!candidate || !timingSafeEqualStrings(candidate, row.password_hash))
      return c.json({ error: "password required" }, 401);
  }
  // Atomic claim: concurrent opens cannot exceed max_views / outlive
  // revocation or expiry between the check above and the increment.
  const claimed = await c.env.DB.prepare(
    `UPDATE share_links SET view_count=view_count+1 WHERE id=?
     AND revoked=0 AND view_count<max_views
     AND datetime(expires_at)>datetime(?)`
  ).bind(row.id, new Date().toISOString()).run();
  if ((claimed.meta.changes ?? 0) !== 1)
    return c.json({ error: "gone" }, 410);
  const mail = await c.env.DB.prepare(
    "SELECT id,source,address,created_at,raw FROM raw_mails WHERE id=?"
  ).bind(row.mail_id).first() as { raw?: string } | null;
  if (!mail) return c.json({ error: "gone" }, 410);
  const parsed = mail.raw ? await commonParseMail({ rawEmail: mail.raw }) : null;
  return c.json({ subject: parsed?.subject ?? "", text: parsed?.text ?? "",
    sender: parsed?.sender ?? "" },
    200, { "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" });
}

// Domains (admin)
export const listDomains = async (c: C) => c.json(
  (await c.env.DB.prepare("SELECT * FROM domains ORDER BY domain").all()).results);
export async function upsertDomain(c: C) {
  const parsedBody = await c.req.json() as unknown;
  const b = (parsedBody && typeof parsedBody === "object"
    && !Array.isArray(parsedBody) ? parsedBody : {}) as Record<string, unknown>;
  const domain = String(
    (typeof b.domain === "string" && b.domain) || c.req.param("domain") || ""
  ).trim().toLowerCase();
  if (!validDomain(domain)) return c.json({ error: "invalid domain" }, 400);
  await c.env.DB.prepare(
    `INSERT INTO domains (domain,enabled,is_default,catch_all,max_addresses,allow_subdomain)
     VALUES (?,?,?,?,?,?) ON CONFLICT(domain) DO UPDATE SET enabled=excluded.enabled,
     is_default=excluded.is_default, catch_all=excluded.catch_all,
     max_addresses=excluded.max_addresses, allow_subdomain=excluded.allow_subdomain,
     updated_at=datetime('now')`
  ).bind(domain, b.enabled === false ? 0 : 1, b.is_default ? 1 : 0,
    b.catch_all ? 1 : 0, clampFiniteInt(b.max_addresses, 0, 0, 1_000_000),
    b.allow_subdomain ? 1 : 0).run();
  return c.json({ success: true, domain });
}
export async function deleteDomain(c: C) {
  await c.env.DB.prepare("DELETE FROM domains WHERE domain=?")
    .bind(c.req.param("domain")).run();
  return c.json({ success: true });
}
export const domainHealth = async (c: C) => {
  const row = await c.env.DB.prepare("SELECT * FROM domains WHERE domain=?")
    .bind(c.req.param("domain")).first();
  return row ? c.json(row) : c.json({ error: "not found" }, 404);
};

// Push admin settings (masked) + test + user subscriptions
const loadPush = (c: C) => getJsonSetting(c, CONSTANTS.PUSH_SETTINGS_KEY);
export async function getPushSettings(c: C) {
  const s = await loadPush(c);
  const env = settingsToEnv(s, c.env as never);
  return c.json({ settings: maskSettings(s || {}),
    channels: pushSettingsView(s, c.env as never),
    enabled: enabledChannels(env as never) });
}
export async function putPushSettings(c: C) {
  const merged = mergeSettings((await loadPush(c)) || {},
    normalizePushPut(await c.req.json() as Record<string, unknown>));
  await saveSetting(c, CONSTANTS.PUSH_SETTINGS_KEY, JSON.stringify(merged));
  return c.json({ success: true, settings: maskSettings(merged),
    channels: pushSettingsView(merged, c.env as never) });
}
export async function testPush(c: C) {
  const parsedBody = await c.req.json().catch(() => ({})) as unknown;
  const b = (parsedBody && typeof parsedBody === "object"
    && !Array.isArray(parsedBody) ? parsedBody : {}) as { channel?: unknown };
  if (b.channel !== undefined && b.channel !== null && b.channel !== ""
      && !CHANNELS.includes(b.channel as never))
    return c.json({ error: "invalid channel" }, 400);
  const env = settingsToEnv(await loadPush(c), c.env as never);
  const sent = await dispatchPush(env as never,
    { kind: "code", title: "Push test", body: "temp-mail push test",
      dedupKey: `test|${Date.now()}` },
    typeof b.channel === "string" && b.channel ? b.channel : undefined);
  return c.json({ ok: sent.length > 0, sent });
}
export async function putSubscriptions(c: C) {
  const { user_id } = c.get("userPayload");
  const parsedBody = await c.req.json() as unknown;
  const b = (parsedBody && typeof parsedBody === "object"
    && !Array.isArray(parsedBody) ? parsedBody : {}) as
    { subscriptions?: unknown };
  const normalized = normalizeSubscriptions(b.subscriptions);
  if (!normalized.ok) return c.json({ error: normalized.error }, 400);
  const subs = normalized.subscriptions;
  // Every referenced address must belong to this user (users_address);
  // validate before deleting anything so a bad request keeps old rows.
  const addressIds = [...new Set(subs.map(x => x.address_id)
    .filter((x): x is number => x !== null))];
  if (addressIds.length) {
    const { results } = await c.env.DB.prepare(
      `SELECT address_id FROM users_address WHERE user_id=?
       AND address_id IN (${addressIds.map(() => "?").join(",")})`
    ).bind(user_id, ...addressIds).all();
    const owned = new Set((results as { address_id: number }[])
      .map(r => r.address_id));
    if (addressIds.some(id => !owned.has(id)))
      return c.json({ error: "address not owned" }, 400);
  }
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id=?")
      .bind(user_id),
    ...subs.map(x => c.env.DB.prepare(
      "INSERT INTO push_subscriptions (user_id,address_id,channel,filter_json,enabled) VALUES (?,?,?,?,?)"
    ).bind(user_id, x.address_id, x.channel, x.filterJson,
      x.enabled ? 1 : 0)),
  ]);
  return c.json({ success: true });
}
