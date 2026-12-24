// Mail distribution core (pure, unit-tested): search params/SQL, share
// tokens, domain validation, attachment policy. No secrets logged.
export const clampLimit = (v: unknown, def = 20) =>
  Math.min(100, Math.max(1, parseInt(String(v ?? def), 10) || def));
// Finite-number clamp for JSON inputs: NaN/Infinity/non-numeric fall back
// to the default instead of propagating (NaN dates/binds throw 500s).
export function clampFiniteInt(v: unknown, def: number, min: number,
    max: number): number {
  if (v === undefined || v === null || v === "") return def;
  const n = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
export interface SearchParams { q: string; from: string; to: string;
  subject: string; hasAttachment: boolean; since: string; until: string;
  limit: number; cursor: number; }
export function parseSearch(query: Record<string, string>): SearchParams {
  return { q: query.q || "", from: query.from || "", to: query.to || "",
    subject: query.subject || "", hasAttachment: query.has_attachment === "1",
    since: query.since || "", until: query.until || "",
    limit: clampLimit(query.limit), cursor: Math.max(0, parseInt(query.cursor || "0", 10) || 0) };
}
// Escape LIKE wildcards so user input matches literally (with ESCAPE '\').
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");
// Quote q as one FTS5 phrase: embedded quotes doubled, so OR/NEAR/column
// filters/'*' in user input are literal phrase terms, never query syntax
// (and can never raise an FTS5 syntax error).
export const ftsPhrase = (q: string) => `"${q.replace(/"/g, '""')}"`;
// scopeSql/scopeParams enforce ownership (address / user join / admin none).
// FTS5 when available (mails_fts), LIKE fallback otherwise; all bound params.
export function buildSearch(p: SearchParams, scopeSql: string,
    scopeParams: unknown[], useFts: boolean) {
  const where: string[] = [], params: unknown[] = [];
  if (scopeSql) { where.push(scopeSql); params.push(...scopeParams); }
  if (p.q && useFts) { where.push("rm.id IN (SELECT rowid FROM mails_fts WHERE mails_fts MATCH ?)");
    params.push(ftsPhrase(p.q)); }
  else if (p.q) { where.push("(rm.raw LIKE ? ESCAPE '\\' OR rm.source LIKE ? ESCAPE '\\')");
    params.push(`%${escapeLike(p.q)}%`, `%${escapeLike(p.q)}%`); }
  if (p.from) { where.push("rm.source LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(p.from)}%`); }
  if (p.to) { where.push("rm.address = ?"); params.push(p.to); }
  if (p.subject) { where.push("rm.raw LIKE ? ESCAPE '\\'");
    params.push(`%Subject:%${escapeLike(p.subject)}%`); }
  if (p.hasAttachment) where.push("rm.raw LIKE '%Content-Disposition: attachment%'");
  if (p.since) { where.push("rm.created_at >= ?"); params.push(p.since); }
  if (p.until) { where.push("rm.created_at <= ?"); params.push(p.until); }
  if (p.cursor) { where.push("rm.id < ?"); params.push(p.cursor); }
  const sql = `SELECT rm.id, rm.message_id, rm.source, rm.address, rm.is_unread, rm.created_at`
    + ` FROM raw_mails rm${scopeSql.includes("JOIN") ? "" : ""}`
    + (where.length ? ` WHERE ${where.join(" AND ")}` : "")
    + ` ORDER BY rm.id DESC LIMIT ?`;
  return { sql, params: [...params, p.limit] };
}
export const SHARE_DEFAULT_TTL_DAYS = 7, SHARE_DEFAULT_MAX_VIEWS = 10;
export const SHARE_MAX_PASSWORD_LENGTH = 256;
export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}
const hex = (b: Uint8Array) =>
  [...b].map(x => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => /^[0-9a-f]+$/i.test(s) && s.length % 2 === 0
  ? Uint8Array.from(s.match(/../g)!.map(h => parseInt(h, 16))) : null;
// Share passwords: salted PBKDF2-HMAC-SHA256 (100k iterations, ~tens of ms
// in Workers; share opens are rate-limited). Stored format:
// pbkdf2-sha256$<iterations>$<salt hex>$<hash hex>. Legacy rows hold a bare
// unsalted SHA256 hex and still verify via sharePasswordCandidate.
export const SHARE_PBKDF2_ITERATIONS = 100_000;
async function pbkdf2Hex(password: string, salt: Uint8Array,
    iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw",
    new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    key, 256);
  return hex(new Uint8Array(bits));
}
export async function hashSharePassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const digest = await pbkdf2Hex(password, salt, SHARE_PBKDF2_ITERATIONS);
  return `pbkdf2-sha256$${SHARE_PBKDF2_ITERATIONS}$${hex(salt)}$${digest}`;
}
// Recompute the stored-format candidate for `password` so the caller can
// constant-time compare it against the stored value. Returns null for a
// malformed/oversized stored hash (never throws, never unbounded work).
export async function sharePasswordCandidate(password: string,
    stored: string): Promise<string | null> {
  if (!stored.startsWith("pbkdf2-sha256$")) return sha256Hex(password); // legacy
  const parts = stored.split("$");
  if (parts.length !== 4) return null;
  const iterations = Number(parts[1]);
  const salt = unhex(parts[2]);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 600_000
      || !salt || salt.length < 8 || salt.length > 64
      || !/^[0-9a-f]{64}$/i.test(parts[3])) return null;
  const digest = await pbkdf2Hex(password, salt, iterations);
  return `pbkdf2-sha256$${iterations}$${parts[2].toLowerCase()}$${digest}`;
}
export const newShareToken = () =>
  [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, "0")).join("");
export function shareUsable(row: { expires_at: string; max_views: number;
    view_count: number; revoked: number }, now = new Date()): boolean {
  return !row.revoked && new Date(row.expires_at) > now && row.view_count < row.max_views;
}
export function validDomain(d: unknown): boolean {
  if (typeof d !== "string") return false;
  const domain = d.trim().toLowerCase();
  if (!domain || domain.length > 253) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return false;
  return labels.every(label => label.length >= 1 && label.length <= 63
    && /^[a-z0-9-]+$/.test(label)
    && !label.startsWith("-") && !label.endsWith("-"));
}
export const INLINE_TYPES = ["image/png", "image/jpeg", "image/gif",
  "image/webp", "application/pdf", "text/plain"];
// Attachment header safety: mime is a strict type/subtype token pair
// (parameters stripped), anything else falls back to octet-stream.
export function sanitizeMimeType(mime: unknown): string {
  if (typeof mime !== "string") return "application/octet-stream";
  const base = mime.split(";")[0].trim().toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(base)
    ? base : "application/octet-stream";
}
export const attachmentDisposition = (mime: string) =>
  INLINE_TYPES.includes(sanitizeMimeType(mime)) ? "inline" : "attachment"; // svg/html never inline
// Filename for Content-Disposition: basename only, no controls/quotes/
// backslashes (header injection), length-capped, never empty.
export function sanitizeFilename(name: unknown): string {
  const base = typeof name === "string"
    ? name.split(/[\\/]/).pop() ?? "" : "";
  // eslint-disable-next-line no-control-regex -- stripping controls is the point
  const clean = base.replace(/[\u0000-\u001f\u007f"\\]/g, "").trim()
    .slice(0, 200).trim();
  return clean && clean !== "." && clean !== ".." ? clean : "attachment";
}
// RFC 5987 header value: ASCII fallback + UTF-8 filename* (raw non-ASCII
// in a header value throws in Workers/undici).
export function attachmentContentDisposition(mime: string,
    filename: unknown): string {
  const name = sanitizeFilename(filename);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_") || "attachment";
  const encoded = encodeURIComponent(name)
    .replace(/['()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${attachmentDisposition(mime)}; filename="${ascii}"; `
    + `filename*=UTF-8''${encoded}`;
}
// Strict attachment index: "0"/"12" only; "-1"/"abc"/"1abc" are invalid
// (parseInt would silently map them to -1/0/1).
export function parseAttachmentIndex(v: unknown): number | null {
  if (typeof v !== "string" || !/^\d+$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
