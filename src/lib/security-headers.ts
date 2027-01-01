/**
 * Response headers for a hosted app and the workspace preview.
 * Hosted means VERCEL_ENV or BETTER_AUTH_URL is set. The workspace preview
 * leaves both blank and shows the app in an iframe, so framing headers stay off there.
 */

const ALWAYS_SECURITY_HEADERS: readonly (readonly [string, string])[] = [
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["Permissions-Policy", "camera=(), microphone=(), geolocation=()"],
];

/** The policy is enforced. CSP_MODE=report is the fallback. */
export const SECURITY_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; frame-src https://challenges.cloudflare.com; form-action 'self' https://checkout.stripe.com; base-uri 'self'; frame-ancestors 'none'; object-src 'none'";

export function cspHeaderName(
  mode: string | undefined,
): "Content-Security-Policy" | "Content-Security-Policy-Report-Only" {
  return mode?.trim().toLowerCase() === "report"
    ? "Content-Security-Policy-Report-Only"
    : "Content-Security-Policy";
}

/** Registration, consent and attendee app links must not be stored by a shared cache. */
export function noStorePath(pathname: string): boolean {
  return pathname.startsWith("/r/") || pathname.startsWith("/c/") || pathname.startsWith("/a/");
}

export function securityHeaderEntries(
  hosted: boolean,
  cspMode?: string,
): readonly (readonly [string, string])[] {
  if (!hosted) return ALWAYS_SECURITY_HEADERS;
  return [
    ...ALWAYS_SECURITY_HEADERS,
    ["Strict-Transport-Security", "max-age=31536000"],
    ["X-Frame-Options", "DENY"],
    [cspHeaderName(cspMode), SECURITY_CSP],
  ];
}

/** Add security headers that are not already set. */
export function applySecurityHeaders(headers: Headers, hosted: boolean, cspMode?: string): void {
  for (const [name, value] of securityHeaderEntries(hosted, cspMode)) {
    if (!headers.has(name)) headers.set(name, value);
  }
}
