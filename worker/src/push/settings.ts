// Push settings: stored in D1 settings(push_settings), merged over env.
// Secrets masked server-side on GET; PUT with masked/empty keeps old,
// explicit null clears. Never log values.
export type Channel = "bark"|"mbark"|"ntfy"|"telegram"|"pushplus"|"webhook"|"serverchan";
export const CHANNELS: Channel[] = ["bark","mbark","ntfy","telegram","pushplus","webhook","serverchan"];
export const SECRET_FIELDS: Record<string,string[]> = {
  bark:["url","encKey"], mbark:["topic","token"], ntfy:["topic","token"],
  telegram:["botToken","chatId"], pushplus:["token"],
  webhook:["url","secret"], serverchan:["sendKey"] };
export type PushSettings = { dedupSeconds?: number } &
  Partial<Record<Channel, Record<string, string|boolean|null|undefined>>>;
export const maskSecret = (v?: string|null) =>
  !v ? "" : v.length<=4 ? "****" : `****${v.slice(-4)}`;
export const isMasked = (v: unknown) => typeof v==="string" && v.startsWith("****");
export function defaultSettings(): PushSettings {
  return { dedupSeconds:300, pushplus:{ channel:"wechat" } };
}
// Known internal fields per channel (plus boolean `enabled`). Anything
// else — unknown fields, __proto__/constructor/prototype, non-string or
// overlong values — is dropped on write and never echoed on read, so the
// internal PUT shape cannot persist arbitrary keys/values.
export const CHANNEL_FIELDS: Record<Channel,string[]> = {
  bark:["url","encKey","group"], mbark:["url","token","topic"],
  ntfy:["url","topic","token"], telegram:["botToken","chatId"],
  pushplus:["token","channel","topic","url"], webhook:["url","secret"],
  serverchan:["sendKey","url"] };
export const MAX_PUSH_VALUE_LENGTH = 4096;
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const validValue = (v: unknown): v is string =>
  typeof v === "string" && v.length <= MAX_PUSH_VALUE_LENGTH;
// Copy only allowlisted, well-typed fields of one channel. `keepNull`
// preserves explicit nulls (clear-on-merge semantics for incoming patches).
function pickChannel(ch: Channel, raw: unknown, keepNull: boolean) {
  const out: Record<string, string|boolean|null> = {};
  if (!isPlainObject(raw)) return out;
  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  for (const f of CHANNEL_FIELDS[ch]) {
    const v = raw[f];
    if (validValue(v)) out[f] = v;
    else if (keepNull && v === null) out[f] = null;
  }
  return out;
}
const validDedup = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const clampDedup = (v: number) =>
  Math.min(86400, Math.max(0, Math.floor(v)));
export function maskSettings(s: PushSettings): PushSettings {
  const out: PushSettings = {};
  if (validDedup(s?.dedupSeconds)) out.dedupSeconds = clampDedup(s.dedupSeconds);
  for (const ch of CHANNELS) {
    if (!isPlainObject(s?.[ch])) continue;
    const picked = pickChannel(ch, s[ch], false);
    for (const f of SECRET_FIELDS[ch])
      if (typeof picked[f] === "string" && picked[f])
        picked[f] = maskSecret(picked[f] as string);
    out[ch] = picked;
  }
  if (!out.pushplus) out.pushplus={};
  if (!out.pushplus.channel) out.pushplus.channel="wechat";
  return out;
}
export function mergeSettings(oldS: PushSettings, inc: PushSettings): PushSettings {
  // Start from a sanitized copy of the stored settings so previously
  // persisted junk fields are purged on the next save.
  const out: PushSettings = {};
  if (validDedup(oldS?.dedupSeconds))
    out.dedupSeconds = clampDedup(oldS.dedupSeconds);
  for (const ch of CHANNELS)
    if (isPlainObject(oldS?.[ch])) out[ch] = pickChannel(ch, oldS[ch], false);
  if (validDedup(inc?.dedupSeconds)) out.dedupSeconds = clampDedup(inc.dedupSeconds);
  for (const ch of CHANNELS) {
    if (!isPlainObject(inc?.[ch])) continue;
    out[ch] = { ...(out[ch]||{}) };
    for (const [k,v] of Object.entries(pickChannel(ch, inc[ch], true))) {
      if (SECRET_FIELDS[ch].includes(k) && (v===""||isMasked(v))) continue; // keep
      if (v===null) delete out[ch]![k]; else out[ch]![k]=v;
    }
  }
  if (!out.pushplus?.channel) out.pushplus={...(out.pushplus||{}),channel:"wechat"};
  return out;
}
// Settings -> env-shaped config for dispatch; env is fallback per-field.
export function settingsToEnv(s: PushSettings|null, env: Record<string,string|undefined>) {
  const g=(ch:Channel,k:string,envk:string)=> {
    const v=s?.[ch]?.[k]; return (validValue(v)&&v)?v:env[envk]; };
  const en=(ch:Channel)=> s?.[ch]?.enabled;
  const out: Record<string,string|undefined> = { ...env,
    BARK_URL:g("bark","url","BARK_URL"), BARK_ENC_KEY:g("bark","encKey","BARK_ENC_KEY"),
    BARK_GROUP:g("bark","group","BARK_GROUP"),
    MBARK_URL:g("mbark","url","MBARK_URL"), MBARK_TOKEN:g("mbark","token","MBARK_TOKEN"),
    MBARK_TOPIC:g("mbark","topic","MBARK_TOPIC"),
    NTFY_URL:(()=>{ const u=g("ntfy","url","NTFY_URL");
      const t=g("ntfy","topic","NTFY_TOPIC");
      return u&&t&&!u.replace(/\/$/,"").endsWith("/"+t)
        ? `${u.replace(/\/$/,"")}/${t}` : u; })(),
    NTFY_TOKEN:g("ntfy","token","NTFY_TOKEN"),
    PUSH_TELEGRAM_BOT_TOKEN:g("telegram","botToken","PUSH_TELEGRAM_BOT_TOKEN"),
    PUSH_TELEGRAM_CHAT_ID:g("telegram","chatId","PUSH_TELEGRAM_CHAT_ID"),
    PUSHPLUS_TOKEN:g("pushplus","token","PUSHPLUS_TOKEN"),
    PUSHPLUS_CHANNEL:g("pushplus","channel","PUSHPLUS_CHANNEL")||"wechat",
    PUSHPLUS_TOPIC:g("pushplus","topic","PUSHPLUS_TOPIC"),
    PUSHPLUS_URL:g("pushplus","url","PUSHPLUS_URL"),
    PUSH_WEBHOOK_URL:g("webhook","url","PUSH_WEBHOOK_URL"),
    PUSH_WEBHOOK_SECRET:g("webhook","secret","PUSH_WEBHOOK_SECRET"),
    SERVERCHAN_SENDKEY:g("serverchan","sendKey","SERVERCHAN_SENDKEY"),
    SERVERCHAN_URL:g("serverchan","url","SERVERCHAN_URL"),
  };
  for (const ch of CHANNELS) { const e=en(ch);
    if (typeof e==="boolean") out[`PUSH_ENABLE_${ch.toUpperCase()}`]=String(e); }
  if (validDedup(s?.dedupSeconds)) out.PUSH_DEDUP_SECONDS=String(clampDedup(s.dedupSeconds));
  return out;
}

// Frontend contract (PushSettings.vue): channels keyed by id with
// enabled/configured/secretConfigured + non-secret values. Effective
// config = D1 settings merged over env/Secret bindings, so a channel
// configured only via Secret (e.g. BARK_URL/BARK_ENC_KEY) shows as
// configured+enabled. Secret values are never returned, only presence.
const UI_FIELDS: Record<Channel, { secret: Record<string,string>;
  plain: Record<string,string> }> = {
  bark: { secret: { endpoint:"url", encryptionKey:"encKey" },
    plain: { group:"group" } },
  mbark: { secret: { topic:"topic", token:"token" }, plain: { server:"url" } },
  ntfy: { secret: { topic:"topic", token:"token" }, plain: { server:"url" } },
  telegram: { secret: { botToken:"botToken", chatId:"chatId" }, plain: {} },
  pushplus: { secret: { token:"token" },
    plain: { channel:"channel", topic:"topic", url:"url" } },
  webhook: { secret: { url:"url", signingSecret:"secret" }, plain: {} },
  serverchan: { secret: { sendKey:"sendKey" }, plain: { url:"url" } },
};
const CONFIGURED: Record<Channel,(e:Record<string,string|undefined>)=>boolean> = {
  bark: e=>!!(e.BARK_URL&&e.BARK_ENC_KEY), mbark: e=>!!e.MBARK_URL,
  ntfy: e=>!!e.NTFY_URL,
  telegram: e=>!!(e.PUSH_TELEGRAM_BOT_TOKEN&&e.PUSH_TELEGRAM_CHAT_ID),
  pushplus: e=>!!e.PUSHPLUS_TOKEN, webhook: e=>!!e.PUSH_WEBHOOK_URL,
  serverchan: e=>!!e.SERVERCHAN_SENDKEY,
};
export function pushSettingsView(s: PushSettings|null,
    env: Record<string,string|undefined>) {
  const eff = settingsToEnv(s, env);
  const channels: Record<string, Record<string, unknown>> = {};
  for (const ch of CHANNELS) {
    const configured = CONFIGURED[ch](eff);
    const sw = eff[`PUSH_ENABLE_${ch.toUpperCase()}`]?.toLowerCase();
    const secretConfigured: Record<string, boolean> = {};
    for (const [ui, internal] of Object.entries(UI_FIELDS[ch].secret))
      secretConfigured[ui] = !!(s?.[ch]?.[internal] ||
        eff[envKeyFor(ch, internal)]);
    const view: Record<string, unknown> = { configured, secretConfigured,
      enabled: configured && sw!=="false" && sw!=="0" };
    for (const [ui, internal] of Object.entries(UI_FIELDS[ch].plain)) {
      const stored = s?.[ch]?.[internal];
      view[ui] = validValue(stored) ? stored :
        (ch==="pushplus"&&ui==="channel" ? "wechat" :
         eff[envKeyFor(ch, internal)] ?? "");
    }
    channels[ch] = view;
  }
  return channels;
}
function envKeyFor(ch: Channel, internal: string): string {
  const map: Record<string,string> = {
    "bark.url":"BARK_URL", "bark.encKey":"BARK_ENC_KEY",
    "bark.group":"BARK_GROUP", "mbark.url":"MBARK_URL",
    "mbark.topic":"MBARK_TOPIC", "mbark.token":"MBARK_TOKEN",
    "ntfy.url":"NTFY_URL", "ntfy.topic":"NTFY_TOPIC",
    "ntfy.token":"NTFY_TOKEN", "telegram.botToken":"PUSH_TELEGRAM_BOT_TOKEN",
    "telegram.chatId":"PUSH_TELEGRAM_CHAT_ID",
    "pushplus.token":"PUSHPLUS_TOKEN", "pushplus.channel":"PUSHPLUS_CHANNEL",
    "pushplus.topic":"PUSHPLUS_TOPIC", "webhook.url":"PUSH_WEBHOOK_URL",
    "webhook.secret":"PUSH_WEBHOOK_SECRET",
    "serverchan.sendKey":"SERVERCHAN_SENDKEY", "serverchan.url":"SERVERCHAN_URL",
  };
  return map[`${ch}.${internal}`] || "";
}
// Accept the frontend PUT shape {channel, enabled, ...plain, secrets:{}}
// as well as the internal shape {bark:{...}}. Both are reduced to the
// per-channel field allowlist with type/length checks; unknown or
// dangerous keys (__proto__/constructor/...) never pass through.
// Empty/masked secrets are dropped so saving never overwrites D1 or
// Secret-backed config; clearSecrets:[uiField] explicitly clears a value.
export function normalizePushPut(body: Record<string, unknown>): PushSettings {
  if (!isPlainObject(body)) return {};
  const ch = body.channel as Channel;
  if (!CHANNELS.includes(ch)) {
    // Internal shape: sanitize each channel + dedupSeconds, drop the rest.
    const out: PushSettings = {};
    if (validDedup(body.dedupSeconds))
      out.dedupSeconds = clampDedup(body.dedupSeconds as number);
    for (const c of CHANNELS)
      if (isPlainObject(body[c])) out[c] = pickChannel(c, body[c], true);
    return out;
  }
  const patch: Record<string, string|boolean|null> = {};
  if (typeof body.enabled==="boolean") patch.enabled = body.enabled;
  for (const [ui, internal] of Object.entries(UI_FIELDS[ch].plain))
    if (validValue(body[ui])) patch[internal] = body[ui] as string;
  const secrets = isPlainObject(body.secrets) ? body.secrets : {};
  for (const [ui, internal] of Object.entries(UI_FIELDS[ch].secret)) {
    const v = secrets[ui];
    if (validValue(v) && v && !isMasked(v)) patch[internal] = v;
  }
  if (Array.isArray(body.clearSecrets))
    for (const ui of body.clearSecrets) {
      const internal = typeof ui === "string" ? UI_FIELDS[ch].secret[ui] : undefined;
      if (internal) patch[internal] = null;
    }
  return { [ch]: patch } as PushSettings;
}

// User push subscriptions (PUT /user_api/push/subscriptions): shape-only
// validation here; address ownership is checked against D1 by the caller.
export const MAX_SUBSCRIPTIONS = 200;
export const MAX_SUBSCRIPTION_FILTER_BYTES = 4096;
export interface NormalizedSubscription {
  address_id: number|null; channel: Channel;
  filterJson: string; enabled: boolean;
}
export function normalizeSubscriptions(input: unknown):
    { ok: true; subscriptions: NormalizedSubscription[] }
    | { ok: false; error: string } {
  if (input === undefined || input === null)
    return { ok: true, subscriptions: [] };
  if (!Array.isArray(input)) return { ok: false, error: "invalid subscriptions" };
  if (input.length > MAX_SUBSCRIPTIONS)
    return { ok: false, error: "too many subscriptions" };
  const out: NormalizedSubscription[] = [];
  for (const raw of input) {
    if (!isPlainObject(raw)) return { ok: false, error: "invalid subscription" };
    if (!CHANNELS.includes(raw.channel as Channel)) continue; // unknown: skip
    let addressId: number|null = null;
    if (raw.address_id !== undefined && raw.address_id !== null) {
      const n = typeof raw.address_id === "number"
        || typeof raw.address_id === "string" ? Number(raw.address_id) : NaN;
      if (!Number.isSafeInteger(n) || n <= 0)
        return { ok: false, error: "invalid address_id" };
      addressId = n;
    }
    const filter = raw.filter ?? {};
    if (!isPlainObject(filter)) return { ok: false, error: "invalid filter" };
    const filterJson = JSON.stringify(filter);
    if (new TextEncoder().encode(filterJson).length
        > MAX_SUBSCRIPTION_FILTER_BYTES)
      return { ok: false, error: "filter too large" };
    out.push({ address_id: addressId, channel: raw.channel as Channel,
      filterJson, enabled: raw.enabled !== false });
  }
  return { ok: true, subscriptions: out };
}
