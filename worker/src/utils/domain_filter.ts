// Exact domain-suffix filter for admin mail/address history queries.
// Matches only `local@domain`, not subdomains or look-alike suffixes
// (e.g. `x@sub.example.com` / `x@example.com.evil.com` for `example.com`).
// Uses substr() instead of LIKE so `%`/`_` in input can never widen the match.
export const domainSuffixFilter = (
    column: string,
    domain: string | undefined | null
): { clause: string, params: string[] } => {
    const normalized = (domain || "").trim().toLowerCase().replace(/^@/, "");
    if (!normalized) return { clause: "", params: [] };
    const suffix = `@${normalized}`;
    return {
        clause: `lower(substr(${column}, -length(?))) = ?`,
        params: [suffix, suffix],
    };
};
