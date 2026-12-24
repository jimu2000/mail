// Pluggable push (7): Bark (encrypted) / mbark / ntfy / Telegram Bot /
// PushPlus / generic Webhook / ServerChan (optional). Secrets only via Worker Secret bindings,
// never page config or logs. A channel runs only when configured;
// PUSH_ENABLE_<CHANNEL>=false force-disables it.
export interface PushEvent {
    kind: "code" | "link" | "comment";
    title: string;
    body: string;
    copy?: string;          // code or link, copy-field channels only
    group?: string;
    dedupKey: string;       // caller: hash material, no secrets
}
type Env = Record<string, string | undefined> & {
    KV?: { get(k: string): Promise<string | null>; put(k: string, v: string, o?: object): Promise<void> };
};
const on = (env: Env, name: string, configured: boolean) => {
    const v = env[`PUSH_ENABLE_${name}`]?.toLowerCase();
    if (v === "false" || v === "0") return false;
    if (v === "true" || v === "1") return configured;
    return configured; // default: only configured channels
};
export function enabledChannels(env: Env): string[] {
    const ch: [string, boolean][] = [
        ["BARK", !!(env.BARK_URL && env.BARK_ENC_KEY)],
        ["MBARK", !!env.MBARK_URL],
        ["NTFY", !!env.NTFY_URL],
        ["TELEGRAM", !!(env.PUSH_TELEGRAM_BOT_TOKEN && env.PUSH_TELEGRAM_CHAT_ID)],
        ["PUSHPLUS", !!env.PUSHPLUS_TOKEN],
        ["WEBHOOK", !!env.PUSH_WEBHOOK_URL],
        ["SERVERCHAN", !!env.SERVERCHAN_SENDKEY],
    ];
    return ch.filter(([n, c]) => on(env, n, c)).map(([n]) => n.toLowerCase());
}
// Anti-spam dedup: KV when bound, else per-isolate memory. Window
// PUSH_DEDUP_SECONDS (default 300). Fail-open on KV errors.
const mem = new Map<string, number>();
export async function isDuplicate(env: Env, key: string, now = Date.now()): Promise<boolean> {
    const ttl = Math.max(0, parseInt(env.PUSH_DEDUP_SECONDS || "300", 10) || 0);
    if (!ttl) return false;
    const k = `push-dedup:${key}`;
    try {
        if (env.KV) {
            if (await env.KV.get(k)) return true;
            await env.KV.put(k, "1", { expirationTtl: Math.max(60, ttl) });
            return false;
        }
    } catch { /* fall through to memory */ }
    const exp = mem.get(k) || 0;
    if (exp > now) return true;
    mem.set(k, now + ttl * 1000);
    if (mem.size > 1000) for (const [mk, mv] of mem) if (mv <= now) mem.delete(mk);
    return false;
}
async function bark(env: Env, ev: PushEvent, payload: object) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const iv = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        b => alphabet[b % alphabet.length]).join("");
    const key = await crypto.subtle.importKey("raw",
        new TextEncoder().encode(env.BARK_ENC_KEY!), { name: "AES-CBC" }, false, ["encrypt"]);
    const cipher = await crypto.subtle.encrypt({ name: "AES-CBC", iv: new TextEncoder().encode(iv) },
        key, new TextEncoder().encode(JSON.stringify(payload)));
    const ciphertext = btoa(String.fromCharCode(...new Uint8Array(cipher)));
    await fetch(env.BARK_URL!, { method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ciphertext, iv }).toString() });
}
export function barkPayload(ev: PushEvent): object {
    // APNs 4096B cap: keep ciphertext <=3900 chars (see email/index.ts history)
    const len = (o: object) => { const b = new TextEncoder().encode(JSON.stringify(o)).length;
        return 4 * Math.ceil((b + 16 - (b % 16)) / 3); };
    let p: Record<string, string> = { title: ev.title, body: ev.body, level: "active",
        group: ev.group || "temp-mail", action: "alert" };
    if (ev.copy) p = { ...p, copy: ev.copy, autoCopy: "1", automaticallyCopy: "1" };
    if (ev.copy && len(p) > 3900) p = { title: ev.title, copy: ev.copy, autoCopy: "1" };
    if (ev.copy && len(p) > 3900) p = { title: ev.title, body: "链接过长，去收信箱复制",
        level: "active", group: ev.group || "temp-mail", action: "alert" };
    return p;
}
async function ntfy(env: Env, ev: PushEvent) {
    const headers: Record<string, string> = { Title: encodeURIComponent(ev.title),
        Tags: ev.kind === "comment" ? "speech_balloon" : "key" };
    if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;
    await fetch(env.NTFY_URL!, { method: "POST", headers,
        body: ev.copy ? `${ev.body}\n${ev.copy}` : ev.body });
}
async function mbark(env: Env, ev: PushEvent) {
    const headers: Record<string,string> = { "Content-Type": "application/json" };
    if (env.MBARK_TOKEN) headers.Authorization = `Bearer ${env.MBARK_TOKEN}`;
    await fetch(env.MBARK_URL!, { method: "POST", headers,
        body: JSON.stringify({ kind: ev.kind, title: ev.title, body: ev.body,
            copy: ev.copy || null, group: ev.group || null,
            topic: env.MBARK_TOPIC || null }) });
}
async function serverchan(env: Env, ev: PushEvent) {
    const url = env.SERVERCHAN_URL ||
        `https://sctapi.ftqq.com/${env.SERVERCHAN_SENDKEY}.send`;
    await fetch(url, { method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ title: ev.title,
            desp: ev.copy ? `${ev.body}\n${ev.copy}` : ev.body }).toString() });
}
async function telegram(env: Env, ev: PushEvent) {
    await fetch(`https://api.telegram.org/bot${env.PUSH_TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: env.PUSH_TELEGRAM_CHAT_ID,
            text: `${ev.title}\n${ev.body}${ev.copy ? `\n${ev.copy}` : ""}` }) });
}
async function pushplus(env: Env, ev: PushEvent) {
    await fetch(env.PUSHPLUS_URL || "https://www.pushplus.plus/send", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: env.PUSHPLUS_TOKEN, title: ev.title,
            content: ev.copy ? `${ev.body}\n${ev.copy}` : ev.body,
            channel: env.PUSHPLUS_CHANNEL || "wechat", template: "txt", ...(env.PUSHPLUS_TOPIC ? { topic: env.PUSHPLUS_TOPIC } : {}) }) });
}
async function webhook(env: Env, ev: PushEvent) {
    const body = JSON.stringify({ kind: ev.kind, title: ev.title, body: ev.body,
        copy: ev.copy || null, group: ev.group || null, ts: Date.now() });
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (env.PUSH_WEBHOOK_SECRET) {
        const key = await crypto.subtle.importKey("raw",
            new TextEncoder().encode(env.PUSH_WEBHOOK_SECRET),
            { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
        headers["X-Push-Signature"] = [...new Uint8Array(mac)]
            .map(b => b.toString(16).padStart(2, "0")).join("");
    }
    await fetch(env.PUSH_WEBHOOK_URL!, { method: "POST", headers, body });
}
const SENDERS: Record<string, (e: Env, ev: PushEvent) => Promise<void>> = {
    bark: (e, ev) => bark(e, ev, barkPayload(ev)),
    mbark, ntfy, telegram, pushplus, webhook, serverchan,
};
// Returns channels actually sent. One channel failing never blocks others;
// errors logged by channel name only (no secret/url/token).
export async function dispatchPush(env: Env, ev: PushEvent,
    onlyChannel?: string): Promise<string[]> {
    if (!onlyChannel && await isDuplicate(env, ev.dedupKey)) return [];
    const sent: string[] = [];
    const names = enabledChannels(env).filter(n => !onlyChannel || n === onlyChannel);
    await Promise.all(names.map(async (name) => {
        try { await SENDERS[name](env, ev); sent.push(name); }
        catch { console.error(`push channel failed: ${name}`); }
    }));
    return sent;
}
