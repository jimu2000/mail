// Only real comment-notification senders push "new comment" Bark /
// wake the hub. Recipient address alone must never classify mail:
// a@jimu.eu.org also receives marketing (e.g. hello@coderabbit.ai),
// which was misreported as a GitHub comment.
const GITHUB_COMMENT_SENDERS = new Set([
    "notifications@github.com",
]);
const YOUTUBE_COMMENT_SENDERS = new Set([
    "noreply@youtube.com",
    "no-reply@youtube.com",
    "comment-reply@youtube.com",
]);

export function senderAddress(from: string): string {
    const angled = from.match(/<([^<>]+)>/);
    return (angled ? angled[1] : from).trim().toLowerCase();
}

export function commentMailSource(from: string): "GitHub" | "YouTube" | null {
    const sender = senderAddress(from);
    if (GITHUB_COMMENT_SENDERS.has(sender)) return "GitHub";
    if (YOUTUBE_COMMENT_SENDERS.has(sender)) return "YouTube";
    return null;
}
