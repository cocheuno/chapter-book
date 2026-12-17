/**
 * Security headers on every response. Auto-registered as global h3 middleware
 * because vite.config.ts sets `serverDir: "./server"`.
 *
 * An existing header is left alone, so CORS on /api/public-site and anything
 * the host already set stay as they are.
 */
import { isHosted } from "../../src/lib/auth/hosted-rules";
import { applySecurityHeaders, noStorePath } from "../../src/lib/security-headers";

interface SecurityHeadersEvent {
  url: URL;
  res: { headers: Headers };
}

function hostedNow(): boolean {
  return isHosted({
    vercelEnv: process.env.VERCEL_ENV,
    betterAuthUrl: process.env.BETTER_AUTH_URL,
  });
}

function stamp(headers: Headers, pathname: string): void {
  applySecurityHeaders(headers, hostedNow(), process.env.CSP_MODE);
  if (noStorePath(pathname) && !headers.has("Cache-Control")) {
    headers.set("Cache-Control", "no-store");
  }
}

export default async function securityHeadersMiddleware(
  event: SecurityHeadersEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const pathname = event.url.pathname;
  const result = await next();
  if (result instanceof Response) {
    const headers = new Headers(result.headers);
    stamp(headers, pathname);
    return new Response(result.body, {
      status: result.status,
      statusText: result.statusText,
      headers,
    });
  }
  stamp(event.res.headers, pathname);
  return result;
}
