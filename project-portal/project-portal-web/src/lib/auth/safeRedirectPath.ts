const AUTH_ROUTES = ['/login', '/register', '/forgot-password', '/reset-password'];

/**
 * Validates a post-login redirect target to prevent open redirects (#906).
 * Accepts only same-origin relative paths: a single leading slash, no scheme,
 * no protocol-relative (`//`) or backslash (`/\`) tricks, and not an auth
 * route. Falls back to "/" for anything else.
 */
export function safeRedirectPath(next: string | null | undefined): string {
    if (!next) return '/';

    let candidate = next;
    // Decode once and re-check: a payload like `%2F%2Fevil.com` or
    // `%5Cevil.com` must not slip through as "safe" after decoding.
    try {
        candidate = decodeURIComponent(next);
    } catch {
        return '/';
    }

    if (!candidate.startsWith('/')) return '/';
    if (candidate.startsWith('//')) return '/';
    if (candidate.startsWith('/\\')) return '/';
    // Reject any further scheme-like or backslash content anywhere in the
    // path (e.g. "/\t/evil.com" style tricks, embedded "javascript:").
    if (/[\\]/.test(candidate)) return '/';
    if (/^\/[a-z][a-z0-9+.-]*:/i.test(candidate)) return '/';

    const pathname = candidate.split(/[?#]/)[0];
    if (AUTH_ROUTES.includes(pathname)) return '/';

    return candidate;
}
