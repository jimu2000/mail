/**
 * Local rule-based authentication / registration link extraction.
 * No AI call: scans bare URLs and HTML anchors, scores auth intent from
 * the URL itself plus nearby anchor/context text, and returns the best
 * link only when it clearly looks like verify/activate/register/reset.
 */

const AUTH_URL_KEYWORDS = [
    'verify', 'verification', 'confirm', 'confirmation', 'activate', 'activation',
    'register', 'registration', 'signup', 'sign-up', 'sign_up', 'reset-password',
    'password-reset', 'reset_password', 'magic-link', 'magic_link', 'auth',
    'validate', 'validation', 'enroll', 'invite', 'invitation',
];
const AUTH_CONTEXT = /(verify|verification|confirm|activate|activation|register|registration|sign[\s-]?up|reset (?:your )?password|magic link|invite|invitation|验证|驗證|激活|注册|註冊|确认|確認|重置密码|重設密碼|登录链接|登入連結|邀请|邀請|加入)/i;
const EXCLUDE_URL = /(unsubscribe|opt-?out|privacy|terms|cookie|preferences|manage-subscription|email-preferences|\/help(?:\/|$)|support\.|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|linkedin\.com)/i;
// Static assets (logos/icons/fonts) are never auth links, even when their
// path contains signup/verify words, e.g. gstatic .../signup/.../logo.svg
const STATIC_ASSET = /\.(?:svg|png|jpe?g|gif|webp|ico|css|js|woff2?|ttf|otf)(?:[?#]|$)/i;
const TOKEN_PARAM = /[?&](token|code|key|t|auth|verify|confirmation_token|activation_token)=[^&\s]{4,}/i;
// GitHub notification-mail links are never auth links, however many
// verify/confirm words the commented issue/PR contains: notification
// inbox + unsubscribe-auth, and issue/PR/discussion/commit/etc pages.
// Real GitHub auth paths stay eligible, e.g.
// /users/<name>/emails/<id>/confirm_verification/<token>,
// /password_reset/<token>, /<owner>/<repo>/invitations.
const GITHUB_NOTIFICATION_PATH = /^\/(?:notifications|settings\/notifications)(?:\/|$)|^\/[^/]+\/[^/]+\/(?:issues|pull|discussions|commit|commits|actions|releases|tree|blob|compare|checks)(?:\/|$)|unsubscribe-auth/i;

function cleanUrl(raw: string): string {
    return raw
        .replace(/&amp;/gi, '&')
        .replace(/&quot;.*$/i, '')
        .replace(/[)\]}>.,;:!?'"”’]+$/g, '')
        .trim();
}

interface Candidate { url: string; context: string }

function collectCandidates(text: string): Candidate[] {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    const push = (url: string, context: string) => {
        const cleaned = cleanUrl(url);
        if (!/^https?:\/\//i.test(cleaned)) return;
        const existing = out.find((c) => c.url === cleaned);
        if (existing) {
            // Anchor text alone may lack auth words while the bare-URL
            // context window has them (e.g. forum invite button);
            // merge contexts instead of discarding the richer one.
            existing.context += ' ' + context;
            return;
        }
        seen.add(cleaned);
        out.push({ url: cleaned, context });
    };
    // HTML anchors: href + anchor text as context
    for (const m of text.matchAll(/<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
        push(m[2], m[3].replace(/<[^>]+>/g, ' '));
    }
    // Markdown links [text](url)
    for (const m of text.matchAll(/\[([^\]]{0,120})\]\((https?:\/\/[^)\s]+)\)/gi)) {
        push(m[2], m[1]);
    }
    // Bare URLs with surrounding context window
    for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
        const start = Math.max(0, (m.index ?? 0) - 160);
        push(m[0], text.slice(start, (m.index ?? 0) + m[0].length + 80));
    }
    return out;
}

function score(c: Candidate, subject: string): number {
    if (EXCLUDE_URL.test(c.url) || STATIC_ASSET.test(c.url)) return -100;
    let s = 0;
    let parsed: URL;
    try { parsed = new URL(c.url); } catch { return -100; }
    const host = parsed.hostname.toLowerCase();
    if ((host === 'github.com' || host.endsWith('.github.com'))
        && GITHUB_NOTIFICATION_PATH.test(parsed.pathname)) return -100;
    const pathQuery = `${parsed.pathname}${parsed.search}`.toLowerCase();
    for (const kw of AUTH_URL_KEYWORDS) {
        if (pathQuery.includes(kw)) { s += 3; break; }
    }
    if (TOKEN_PARAM.test(c.url)) s += 2;
    if (AUTH_CONTEXT.test(c.context)) s += 3;
    if (AUTH_CONTEXT.test(subject)) s += 2;
    // Long opaque path segments look like tokens
    if (/\/[A-Za-z0-9_-]{24,}(\/|$|\?)/.test(parsed.pathname)) s += 1;
    return s;
}

/**
 * Extract the best auth/registration link, or null.
 * Requires score >= 4 so plain marketing/homepage links never qualify:
 * e.g. Oracle ".../verify?token=..." scores 3+2 (+subject) and passes,
 * a bare homepage link in a verify mail scores only subject 2 and fails.
 */
export function extractAuthLink(subject: string | undefined, body: string | undefined): string | null {
    const text = (body ?? '').slice(0, 60000);
    if (!/https?:\/\//i.test(text)) return null;
    let best: Candidate | null = null;
    let bestScore = 0;
    for (const c of collectCandidates(text)) {
        const s = score(c, subject ?? '');
        if (s > bestScore) { bestScore = s; best = c; }
    }
    return bestScore >= 4 && best ? best.url : null;
}
