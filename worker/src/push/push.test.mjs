import assert from "node:assert/strict";
import test from "node:test";
import { enabledChannels, isDuplicate, barkPayload, dispatchPush } from "./index.ts";

test("default only configured channels", () => {
    assert.deepEqual(enabledChannels({}), []);
    assert.deepEqual(enabledChannels({ BARK_URL: "x", BARK_ENC_KEY: "k" }), ["bark"]);
    assert.deepEqual(enabledChannels({ PUSHPLUS_TOKEN: "t" }), ["pushplus"]);
    assert.deepEqual(enabledChannels({ NTFY_URL: "https://ntfy.sh/t" }), ["ntfy"]);
});
test("switch force-disables configured channel", () => {
    assert.deepEqual(enabledChannels(
        { BARK_URL: "x", BARK_ENC_KEY: "k", PUSH_ENABLE_BARK: "false" }), []);
});
test("dedup window blocks repeats, 0 disables", async () => {
    assert.equal(await isDuplicate({}, "k1", 1000), false);
    assert.equal(await isDuplicate({}, "k1", 2000), true);
    assert.equal(await isDuplicate({ PUSH_DEDUP_SECONDS: "0" }, "k1", 3000), false);
});
test("bark payload drops copy when link too long for APNs", () => {
    const p = barkPayload({ kind: "link", title: "t", body: "b",
        copy: "https://x/" + "a".repeat(4000), dedupKey: "d" });
    assert.equal(p.copy, undefined);
});
test("dispatch sends only configured, dedups second", async () => {
    const calls = [];
    globalThis.fetch = async (url) => { calls.push(String(url)); return new Response("ok"); };
    const env = { PUSHPLUS_TOKEN: "secret-token", NTFY_URL: "https://ntfy.example/t" };
    const ev = { kind: "code", title: "验证码 123456", body: "b", copy: "123456", dedupKey: "ev1" };
    assert.deepEqual((await dispatchPush(env, ev)).sort(), ["ntfy", "pushplus"]);
    assert.deepEqual(await dispatchPush(env, ev), []);
    assert.equal(calls.length, 2);
});
import { maskSettings, mergeSettings, settingsToEnv } from "./settings.ts";
import { buildSearch, parseSearch, shareUsable, validDomain, attachmentDisposition } from "../mail_distribution/core.ts";
test("mbark and ntfy are independent channels", () => {
    assert.deepEqual(enabledChannels({ MBARK_URL: "https://m/x" }), ["mbark"]);
    assert.deepEqual(enabledChannels({ MBARK_URL: "https://m/x", NTFY_URL: "https://n/t" }).sort(), ["mbark", "ntfy"]);
    assert.deepEqual(enabledChannels({ MBARK_URL: "https://m/x", NTFY_URL: "https://n/t", PUSH_ENABLE_MBARK: "false" }), ["ntfy"]);
    assert.deepEqual(enabledChannels({ MBARK_URL: "https://m/x", NTFY_URL: "https://n/t", PUSH_ENABLE_NTFY: "false" }), ["mbark"]);
});
test("serverchan optional seventh channel", () => {
    assert.deepEqual(enabledChannels({ SERVERCHAN_SENDKEY: "SCTx" }), ["serverchan"]);
});
test("pushplus channel defaults wechat, masking keeps secret on PUT", async () => {
    const calls = [];
    globalThis.fetch = async (url, opts) => { calls.push(JSON.parse(opts.body)); return new Response("ok"); };
    await dispatchPush({ PUSHPLUS_TOKEN: "tok123456" },
        { kind: "code", title: "t", body: "b", dedupKey: "pp1" });
    assert.equal(calls[0].channel, "wechat");
    const masked = maskSettings({ pushplus: { token: "tok123456" } });
    assert.equal(masked.pushplus.token, "****3456");
    assert.equal(masked.pushplus.channel, "wechat");
    const merged = mergeSettings({ pushplus: { token: "tok123456" } }, masked);
    assert.equal(merged.pushplus.token, "tok123456");
    assert.equal(mergeSettings(merged, { pushplus: { token: null } }).pushplus.token, undefined);
    assert.equal(settingsToEnv({}, {}).PUSHPLUS_CHANNEL, "wechat");
});
test("search SQL bound params, FTS and LIKE fallback, limit clamp", () => {
    const p = parseSearch({ q: "hello", limit: "999" });
    assert.equal(p.limit, 100);
    const fts = buildSearch(p, "rm.address = ?", ["a@example.com"], true);
    assert.match(fts.sql, /mails_fts MATCH \?/);
    assert.ok(!fts.sql.includes("hello"));
    const like = buildSearch(p, "rm.address = ?", ["a@example.com"], false);
    assert.match(like.sql, /LIKE \?/);
});
test("share defaults usable/revoked, domain, attachment policy", () => {
    const row = { expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
        max_views: 10, view_count: 9, revoked: 0 };
    assert.equal(shareUsable(row), true);
    assert.equal(shareUsable({ ...row, revoked: 1 }), false);
    assert.equal(shareUsable({ ...row, view_count: 10 }), false);
    assert.equal(validDomain("mail.example.com"), true);
    assert.equal(validDomain("not a domain"), false);
    assert.equal(attachmentDisposition("image/svg+xml"), "attachment");
    assert.equal(attachmentDisposition("image/png"), "inline");
});
import { pushSettingsView, normalizePushPut } from "./settings.ts";
test("secret-backed bark shows configured+enabled, values never returned", () => {
    const env = { BARK_URL: "https://bark.example/devicekey123",
        BARK_ENC_KEY: "0123456789abcdef" };
    const view = pushSettingsView(null, env);
    assert.equal(view.bark.configured, true);
    assert.equal(view.bark.enabled, true);
    assert.deepEqual(view.bark.secretConfigured,
        { endpoint: true, encryptionKey: true });
    assert.ok(!JSON.stringify(view).includes("devicekey123"));
    assert.ok(!JSON.stringify(view).includes("0123456789abcdef"));
    assert.equal(view.mbark.configured, false);
    // explicit disable in D1 wins over Secret presence
    assert.equal(pushSettingsView({ bark: { enabled: false } }, env)
        .bark.enabled, false);
});
test("frontend PUT empty secrets keep stored and secret-backed config", () => {
    const patch = normalizePushPut({ channel: "bark", enabled: true,
        group: "", secrets: { endpoint: "", encryptionKey: "" } });
    assert.deepEqual(patch, { bark: { enabled: true, group: "" } });
    const merged = mergeSettings(
        { bark: { url: "https://bark.example/oldkey", encKey: "oldenc" } },
        patch);
    assert.equal(merged.bark.url, "https://bark.example/oldkey");
    assert.equal(merged.bark.encKey, "oldenc");
    const filled = normalizePushPut({ channel: "bark", enabled: true,
        secrets: { endpoint: "https://bark.example/newkey" } });
    assert.equal(filled.bark.url, "https://bark.example/newkey");
    const cleared = normalizePushPut({ channel: "bark",
        clearSecrets: ["endpoint"] });
    assert.equal(cleared.bark.url, null);
});

import { escapeLike, ftsPhrase, clampFiniteInt, sanitizeFilename,
    sanitizeMimeType, attachmentContentDisposition, parseAttachmentIndex,
    hashSharePassword, sharePasswordCandidate, sha256Hex }
    from "../mail_distribution/core.ts";
import { normalizeSubscriptions, MAX_SUBSCRIPTIONS } from "./settings.ts";

test("search: FTS q is one literal phrase, LIKE wildcards escaped", () => {
    assert.equal(ftsPhrase('a OR b'), '"a OR b"');
    assert.equal(ftsPhrase('x" NEAR/2 *'), '"x"" NEAR/2 *"');
    assert.equal(escapeLike("100%_\\"), "100\\%\\_\\\\");
    const p = parseSearch({ q: "a%b_c", from: "x_y%", subject: "s%_" });
    const fts = buildSearch(p, "rm.address = ?", ["a@example.com"], true);
    assert.equal(fts.params[1], '"a%b_c"');
    assert.match(fts.sql, /rm\.address = \?/); // scope isolation kept
    const like = buildSearch(p, "rm.address = ?", ["a@example.com"], false);
    assert.match(like.sql, /LIKE \? ESCAPE '\\'/);
    assert.ok(like.params.includes("%a\\%b\\_c%"));
    assert.ok(like.params.includes("%x\\_y\\%%"));
    assert.ok(like.params.includes("%Subject:%s\\%\\_%"));
    assert.ok(!like.sql.includes("a%b_c"));
});

test("clampFiniteInt: NaN/non-numeric default, range clamped", () => {
    assert.equal(clampFiniteInt("abc", 7, 1, 90), 7);
    assert.equal(clampFiniteInt(NaN, 10, 1, 1000), 10);
    assert.equal(clampFiniteInt(Infinity, 10, 1, 1000), 10);
    assert.equal(clampFiniteInt(undefined, 7, 1, 90), 7);
    assert.equal(clampFiniteInt({}, 7, 1, 90), 7);
    assert.equal(clampFiniteInt(-5, 0, 0, 1000000), 0);
    assert.equal(clampFiniteInt(99999, 7, 1, 90), 90);
    assert.equal(clampFiniteInt(3.9, 7, 1, 90), 3);
});

test("share password: salted PBKDF2, legacy SHA256 still verifies", async () => {
    const stored = await hashSharePassword("s3cret");
    assert.match(stored, /^pbkdf2-sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    assert.notEqual(await hashSharePassword("s3cret"), stored); // random salt
    assert.equal(await sharePasswordCandidate("s3cret", stored), stored);
    assert.notEqual(await sharePasswordCandidate("wrong", stored), stored);
    const legacy = await sha256Hex("s3cret");
    assert.equal(await sharePasswordCandidate("s3cret", legacy), legacy);
    assert.equal(await sharePasswordCandidate("x",
        "pbkdf2-sha256$99999999$zz$yy"), null); // malformed: no huge work
});

test("attachment filename/mime sanitized, att index strict", () => {
    assert.equal(sanitizeFilename('a\r\nInjected: 1"b.pdf'), "aInjected: 1b.pdf");
    assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
    assert.equal(sanitizeFilename(""), "attachment");
    assert.equal(sanitizeMimeType("text/plain; charset=utf-8"), "text/plain");
    assert.equal(sanitizeMimeType("text/html\r\nX: y"),
        "application/octet-stream");
    assert.equal(sanitizeMimeType("not a mime"), "application/octet-stream");
    const cd = attachmentContentDisposition("application/pdf", "报告\r\n.pdf");
    assert.ok(!/[\r\n]/.test(cd));
    assert.match(cd, /filename\*=UTF-8''%E6%8A%A5%E5%91%8A\.pdf/);
    // header must be constructible (non-ASCII raw would throw)
    assert.ok(new Response("x", { headers: { "Content-Disposition": cd } }));
    assert.equal(parseAttachmentIndex("0"), 0);
    assert.equal(parseAttachmentIndex("12"), 12);
    for (const bad of ["-1", "abc", "1abc", "", " 1", "1.5"])
        assert.equal(parseAttachmentIndex(bad), null);
});

test("validDomain rejects hyphen-edge and overlong labels", () => {
    assert.equal(validDomain("-bad.example.com"), false);
    assert.equal(validDomain("bad-.example.com"), false);
    assert.equal(validDomain("a.-b.com"), false);
    assert.equal(validDomain("xn--nxasmq6b.example.com"), true);
    assert.equal(validDomain(`${"a".repeat(64)}.example.com`), false);
    assert.equal(validDomain("mail.example.com"), true);
});

test("push settings allowlist: dangerous/unknown/overlong dropped", () => {
    const evil = JSON.parse('{"bark":{"url":"https://b/k","__proto__":'
        + '{"polluted":1},"constructor":"x","evil":"y","enabled":"yes"},'
        + '"unknown":{"token":"t"},"dedupSeconds":"x"}');
    const merged = mergeSettings({}, normalizePushPut(evil));
    assert.equal(merged.bark.url, "https://b/k");
    assert.equal(merged.bark.evil, undefined);
    assert.equal(merged.bark.enabled, undefined);
    assert.equal(merged.unknown, undefined);
    assert.equal({}.polluted, undefined);
    assert.equal(mergeSettings({}, { bark: { group: "g".repeat(5000) } })
        .bark.group, undefined);
    assert.equal(mergeSettings({ bark: { evil: "old", group: "g" } }, {})
        .bark.evil, undefined); // stored junk purged on save
    const masked = maskSettings({ bark: { url: "https://b/key1234",
        evil: "secretish" }, hacker: { token: "t" } });
    assert.equal(masked.bark.url, "****1234");
    assert.equal(masked.bark.evil, undefined);
    assert.equal(masked.hacker, undefined);
    // frontend shape: overlong secret / bad clearSecrets do not throw/pass
    const patch = normalizePushPut({ channel: "bark", enabled: true,
        secrets: { endpoint: "x".repeat(5000) }, clearSecrets: "endpoint" });
    assert.deepEqual(patch, { bark: { enabled: true } });
    assert.deepEqual(normalizePushPut(null), {});
    assert.equal(mergeSettings({}, { dedupSeconds: NaN }).dedupSeconds,
        undefined);
});

test("subscriptions shape: caps, filter size, address_id validated", () => {
    assert.deepEqual(normalizeSubscriptions(undefined),
        { ok: true, subscriptions: [] });
    assert.equal(normalizeSubscriptions({}).ok, false);
    assert.equal(normalizeSubscriptions(
        Array.from({ length: MAX_SUBSCRIPTIONS + 1 },
            () => ({ channel: "bark" }))).ok, false);
    assert.equal(normalizeSubscriptions(
        [{ channel: "bark", filter: { x: "y".repeat(5000) } }]).ok, false);
    assert.equal(normalizeSubscriptions(
        [{ channel: "bark", address_id: -1 }]).ok, false);
    assert.equal(normalizeSubscriptions(
        [{ channel: "bark", address_id: "1 OR 1" }]).ok, false);
    const ok = normalizeSubscriptions([
        { channel: "bark", address_id: 5, filter: { a: 1 } },
        { channel: "nope" }, // unknown channel skipped as before
        { channel: "ntfy", enabled: false }]);
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.subscriptions, [
        { address_id: 5, channel: "bark", filterJson: '{"a":1}',
            enabled: true },
        { address_id: null, channel: "ntfy", filterJson: "{}",
            enabled: false }]);
});
