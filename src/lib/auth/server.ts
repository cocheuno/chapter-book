/**
 * Self-hosted Better Auth for THIS app (server-only).
 *
 * Pre-wired for live preview + deploy — do not rewrite this file. To enable
 * local email/password, flip the flag in `./email-password` only (see auth skill).
 *
 * The app runs its own Better Auth at `/api/auth/*`, so the session cookie stays
 * on this app's own origin. Sign-in federates to the shared **Grok auth broker**
 * (`GROK_AUTH_ISSUER`) via the `genericOAuth` plugin — the broker brokers the
 * upstream sign-in methods (Google, X, …) and holds their shared secrets; this
 * app only holds its own client id/secret and names the upstream it wants via
 * each provider's `idp` hint.
 *
 * Tri-mode:
 *   - Deployed: the deployer injects a per-app `GROK_AUTH_*` + `BETTER_AUTH_URL`
 *     + `DATABASE_URL`, so real federated auth is persisted in Postgres.
 *   - Sandbox live preview: no injection -> falls back to the shared **preview
 *     client** (`./preview`) and derives the preview's `https://*.grok-sandbox.com`
 *     origin from the request, so real sign-in works (no demo users). Sessions
 *     and identities persist in the embedded PGLite DB (same DB as app data);
 *     the process restart wipes both. Live-preview iframe clients use a bearer
 *     token (partitioned cookies) — see `client.ts`.
 *   - Off (`VITE_AUTH_ENABLED=false`, the shipped default): no providers;
 *     `requireUserId` resolves a dev user with no database configured, and
 *     throws fail-closed once `DATABASE_URL` is set (see `verify.server.ts`).
 *
 * NEVER import this from client code — it pulls in `pg` + the preview secret +
 * server-only Better Auth internals. The client uses `@/lib/auth/client`;
 * components read the user via `@/lib/auth/use-current-user`; server functions get
 * a verified id via `@/lib/auth/middleware`.
 */
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { bearer, genericOAuth, twoFactor } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { getCookie } from "@tanstack/react-start/server";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { env } from "../env.server";
import {
  founderAllowed,
  hashInviteToken,
  RESET_MINUTES,
  signUpAllowed,
  type SignUpInvite,
} from "../crm/operator-rules";
import { dbSource, ensureDbReady, getPglite, getSql } from "../db";
import { brokerSignInEnabled } from "./broker-rules";
import { emailAndPasswordEnabled } from "./email-password";
import { isHosted, sessionCookieCacheEnabled, trustedOriginsFor } from "./hosted-rules";
import {
  SIGN_IN_LOCKED_CODE,
  SIGN_IN_LOCKED_MESSAGE,
  SIGN_IN_LOCK_FAILURES,
  signInLocked,
} from "./sign-in-lock-rules";
import { clearSignInFailures, noteSignInLocked, readSignInLock, recordSignInFailure, signInLockKey } from "./sign-in-lock";
import { purgeStaleSignInRows } from "./sign-in-purge";
import { shouldPurgeStaleSignIns } from "./sign-in-purge-rules";
import { markResetsUsed, storeResetToken } from "./reset-store.server";
import { GATE_PROVIDER_ID, gateIdentitySessions } from "./gate-session.server";
import { GROK_PROVIDERS } from "./providers";
import { pgliteDialect, refusedDialect } from "./pglite-dialect";
import {
  GROK_ISSUER_DEFAULT,
  PREVIEW_ALLOWED_HOSTS,
  PREVIEW_CLIENT_ID,
  PREVIEW_CLIENT_SECRET,
} from "./preview";

// Kick (and share) PGLite bootstrap as soon as the auth server module loads.
void ensureDbReady();

/**
 * Preview secret must outlive module reloads: PGLite (and its session rows) is
 * stored on `globalThis`, so an HMR re-eval of this file must NOT mint a new
 * signing secret or every existing session becomes invalid mid-dev. Process
 * restart clears both the secret and PGLite together.
 */
const globalAuthRef = globalThis as typeof globalThis & {
  __grokAuthPreviewSecret__?: string;
};
function previewAuthSecret(): string {
  globalAuthRef.__grokAuthPreviewSecret__ ??= randomBytes(32).toString("hex");
  return globalAuthRef.__grokAuthPreviewSecret__;
}

// Explicit off-switch. The deployer sets `VITE_AUTH_ENABLED=true` when it
// provisions auth; set it to "false" to force auth off everywhere (dev user).
const authDisabled = env("VITE_AUTH_ENABLED") === "false";

// Broker federation creds: the deployer injects a per-app client when deployed;
// otherwise fall back to the shared live-preview client, which the broker accepts
// for any `*.grok-sandbox.com` callback (see `./preview`).
const grokIssuer = env("GROK_AUTH_ISSUER") ?? GROK_ISSUER_DEFAULT;
const grokClientId = env("GROK_AUTH_CLIENT_ID") ?? PREVIEW_CLIENT_ID;
const grokClientSecret = env("GROK_AUTH_CLIENT_SECRET") ?? PREVIEW_CLIENT_SECRET;

/** True when federated sign-in is active (real auth is enforced). */
export const authConfigured =
  !authDisabled && Boolean(grokClientId && grokClientSecret);

// This app's own Better Auth origin. When deployed the deployer injects the
// public URL. In the sandbox live preview there's no fixed URL (each preview gets
// a dynamic `*.grok-sandbox.com` host), so we hand Better Auth a dynamic baseURL:
// it derives the origin per-request from the (proxied) host, validated against the
// preview allowlist, which makes the OAuth `redirect_uri` the concrete preview URL
// the broker's preview client accepts.
const explicitBaseURL = env("BETTER_AUTH_URL");
const hosted = isHosted({ vercelEnv: env("VERCEL_ENV"), betterAuthUrl: explicitBaseURL });
const authSecret = env("BETTER_AUTH_SECRET");
if (hosted && !authSecret) {
  throw new Error("BETTER_AUTH_SECRET is not set on this deployment.");
}
const brokerEnabled = brokerSignInEnabled({
  authConfigured,
  betterAuthUrl: explicitBaseURL,
  flag: env("BROKER_SIGNIN"),
  hosted,
});
// Explicit `string[]` (not a readonly tuple) — Better Auth's DynamicBaseURLConfig
// requires a mutable `allowedHosts: string[]`.
const previewAllowedHosts: string[] = [...PREVIEW_ALLOWED_HOSTS];
// Local `npm run dev` (port 8080 contract). Browsers may send Origin as any of
// these for the same server — trusting only `localhost` rejects `127.0.0.1` and
// breaks email/password with "Invalid origin".
const LOCAL_DEV_ORIGINS: string[] = [
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://[::1]:8080",
];
const baseURL = explicitBaseURL ?? {
  // Include loopback hosts so dynamic baseURL resolves for local email/password
  // (not only the preview wildcard).
  allowedHosts: [...previewAllowedHosts, "localhost", "127.0.0.1", "[::1]"],
  // `auto` → trust both http:// and https:// expansions of allowedHosts
  // (preview is https; local dev is http).
  protocol: "auto" as const,
  fallback: "http://localhost:8080",
};

// Origins Better Auth accepts on credentialed POSTs (sign-up/sign-in, etc.).
// Missing entries here surface as FORBIDDEN "Invalid origin".
const trustedOrigins: string[] = trustedOriginsFor({
  hosted,
  vercelEnv: env("VERCEL_ENV"),
  explicitBaseURL,
  localDevOrigins: LOCAL_DEV_ORIGINS,
  previewAllowedHosts,
});

const databaseUrl = env("DATABASE_URL");

// Static broker OAuth endpoints (skip OIDC discovery on every sign-in / callback).
// Discovery would cost an extra network hop to the broker before the popup can
// even redirect to Google/X — the live-preview popup felt stuck on the app for
// that whole round-trip. These paths match the broker's discovery document.
const issuerBase = grokIssuer.replace(/\/+$/, "");
const grokAuthorizationUrl = `${issuerBase}/api/auth/oauth2/authorize`;
const grokTokenUrl = `${issuerBase}/api/auth/oauth2/token`;
const grokUserInfoUrl = `${issuerBase}/api/auth/oauth2/userinfo`;

// Real Postgres when `DATABASE_URL` is set (deployed apps), else the app's
// embedded PGLite (preview) via a Kysely dialect — so Better Auth persists to the
// SAME DB as app data, including email/password users. Both use the Better Auth
// schema from `migrations/auth/0001_auth.sql`, copied into `migrations/` when
// the app turns sign-in on. A refused preview does not build a pool from the URL.
const database =
  dbSource === "refused"
    ? { dialect: refusedDialect(), type: "postgres" as const }
    : databaseUrl
      ? new Pool({ connectionString: databaseUrl })
      : { dialect: pgliteDialect(() => getPglite()), type: "postgres" as const };

/** Session token cookie name — also read by the live-preview popup completion page. */
export const SESSION_TOKEN_COOKIE = "__Host-grok-auth.session_token";

// Built separately so the `betterAuth({...})` call stays easy to edit without
// breaking brackets (models often trip on the conditional plugin spread).
const grokOAuthPlugin = brokerEnabled
  ? genericOAuth({
      config: GROK_PROVIDERS.map(({ providerId, idp }) => ({
        providerId,
        clientId: grokClientId as string,
        clientSecret: grokClientSecret as string,
        // Prefer static endpoints over `discoveryUrl` so initiating (and
        // completing) OAuth does not wait on a broker discovery fetch.
        authorizationUrl: grokAuthorizationUrl,
        tokenUrl: grokTokenUrl,
        userInfoUrl: grokUserInfoUrl,
        scopes: ["openid", "profile", "email"],
        // `prompt: "login"` forces the broker to re-authenticate against the
        // upstream on every sign-in instead of silently reusing an existing
        // broker session. Combined with the broker sending Google
        // `prompt=select_account`, the user always gets the account chooser
        // and can pick (or switch) which account to sign in with.
        authorizationUrlParams: { idp, prompt: "login" },
      })),
    })
  : null;

/** At most one stale-row purge per hour on this process. */
let lastSignInPurgeAt = 0;

async function purgeStaleSignInsIfDue(): Promise<void> {
  const now = Date.now();
  if (!shouldPurgeStaleSignIns(lastSignInPurgeAt, now)) return;
  lastSignInPurgeAt = now;
  try {
    const sql = await getSql();
    await purgeStaleSignInRows(sql);
  } catch {
    console.warn("Could not remove stale sign-in rows.");
  }
}

/**
 * Close open sign-up. A request to `/sign-up/email` needs a live invite token
 * for that email, unless the book is empty (the founder path).
 * A hosted `/sign-in/email` may also drop stale sign-in rows. That never changes this check.
 */
function emailFromBody(body: unknown): string {
  const rawEmail = body && typeof body === "object" && "email" in body ? body.email : "";
  return typeof rawEmail === "string" ? rawEmail : "";
}

const inviteOnlySignUp = createAuthMiddleware(async (ctx) => {
  if (ctx.path === "/sign-in/email" && hosted) {
    await purgeStaleSignInsIfDue();
    const email = emailFromBody(ctx.body);
    if (email !== "") {
      try {
        const sql = await getSql();
        const row = await readSignInLock(sql, signInLockKey(email));
        if (
          signInLocked({
            count: row?.count ?? 0,
            windowStart: row?.windowStart ?? null,
            now: new Date(),
          })
        ) {
          throw new APIError("TOO_MANY_REQUESTS", {
            message: SIGN_IN_LOCKED_MESSAGE,
            code: SIGN_IN_LOCKED_CODE,
          });
        }
      } catch (err) {
        if (err instanceof APIError) throw err;
        console.warn("Could not read the sign-in lock.");
      }
    }
  }
  if (ctx.path !== "/sign-up/email") return;
  const rawEmail =
    ctx.body && typeof ctx.body === "object" && "email" in ctx.body ? ctx.body.email : "";
  const email = typeof rawEmail === "string" ? rawEmail : "";
  const token = (ctx.getHeader("x-invite-token") ?? "").trim();
  const sql = await getSql();
  const chapters = await sql<{ n: number }>`select count(*)::int as n from chapters`;
  const bookEmpty = (chapters[0]?.n ?? 0) === 0;
  let invite: SignUpInvite | null = null;
  if (token) {
    const rows = await sql<{
      email: string;
      expires_at: string | Date;
      accepted_at: string | Date | null;
    }>`
      select email, expires_at, accepted_at
      from operator_invites
      where token_hash = ${hashInviteToken(token)}
    `;
    const row = rows[0];
    if (row) {
      invite = { email: row.email, expiresAt: row.expires_at, acceptedAt: row.accepted_at };
    }
  }
  if (
    !signUpAllowed({
      bookEmpty,
      founderAllowed: founderAllowed(email, {
        founderEmail: env("FOUNDER_EMAIL"),
        databaseUrl: env("DATABASE_URL"),
      }),
      email,
      invite,
    })
  ) {
    throw new APIError("FORBIDDEN", { message: "Chapter Book is invite-only." });
  }
});

/** Count a wrong password, and clear the count when the password is accepted. A bookkeeping failure never changes the answer. */
const signInLockAfter = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/sign-in/email" || !hosted) return;
  const email = emailFromBody(ctx.body);
  if (email === "") return;
  try {
    const sql = await getSql();
    const key = signInLockKey(email);
    const returned = ctx.context.returned;
    if (returned instanceof APIError) {
      if (returned.statusCode === 401) {
        const count = await recordSignInFailure(sql, key);
        if (count === SIGN_IN_LOCK_FAILURES) await noteSignInLocked(sql, email);
      }
      return;
    }
    await clearSignInFailures(sql, key);
  } catch {
    console.warn("Could not record the sign-in result.");
  }
});

export const auth = betterAuth({
  baseURL,
  // Deployed apps inject BETTER_AUTH_SECRET. Preview: process-stable secret on
  // globalThis so HMR doesn't invalidate PGLite-backed sessions (see above).
  secret: authSecret ?? previewAuthSecret(),
  database,

  // CSRF / origin check for credentialed auth POSTs (email sign-up/sign-in, …).
  // See `trustedOrigins` construction above — must cover live preview hosts AND
  // local loopback variants, or clients get "Invalid origin".
  trustedOrigins,

  // Encrypt broker-issued OAuth tokens at rest, and treat the broker's upstreams
  // as trusted first-party identities. The broker owns identity and X emails are
  // synthetic/unverified, so WITHOUT this a login can fail with
  // `account_not_linked` (Better Auth refuses to attach an untrusted, unverified
  // identity to an existing user). Google and X carry DISTINCT emails, so this
  // never merges them into one user — they stay separate identities.
  account: {
    encryptOAuthTokens: true,
    accountLinking: {
      enabled: true,
      trustedProviders: [
        ...(brokerEnabled ? GROK_PROVIDERS.map((p) => p.providerId) : []),
        ...(hosted ? [] : [GATE_PROVIDER_ID]),
      ],
      // X's synthetic email is never "verified", so don't gate linking on the
      // local user's email-verified state.
      requireLocalEmailVerified: false,
    },
  },

  // On a hosted deployment every session read goes to the database.
  session: { cookieCache: { enabled: sessionCookieCacheEnabled(hosted), maxAge: 300 } },

  // Local email/password — toggled only via `./email-password` (not a plugin).
  ...(emailAndPasswordEnabled
    ? {
        emailAndPassword: {
          enabled: true,
          sendResetPassword: async ({ user, token }) => storeResetToken(user.id, token),
          onPasswordReset: async ({ user }) => {
            await markResetsUsed(user.id);
            try {
              const sql = await getSql();
              await clearSignInFailures(sql, signInLockKey(user.email));
            } catch {
              console.warn("Could not clear the sign-in lock.");
            }
          },
          revokeSessionsOnPasswordReset: true,
          resetPasswordTokenExpiresIn: RESET_MINUTES * 60,
        },
      }
    : {}),

  // Reset links are issued only by an admin through auth.api (see password-reset.server.ts); the public endpoint stays closed.
  disabledPaths: ["/request-password-reset"],

  // The sign-in limit is stored in the database so it holds across function
  // instances. The default rule and each plugin's own rules stay as they are.
  rateLimit: {
    enabled: hosted,
    storage: "database",
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-up/email": { window: 60, max: 5 },
      "/reset-password": { window: 60, max: 5 },
    },
  },

  hooks: {
    before: inviteOnlySignUp,
    after: signInLockAfter,
  },

  // `__Host-` prefixed cookies: the browser REFUSES any same-named cookie that
  // carries a `Domain` attribute, so a sibling `*.grok.me` app cannot "toss" a
  // `Domain=.grok.me` session cookie onto this app. `__Host-` requires Secure +
  // Path=/ + no Domain; Better Auth otherwise uses `__Secure-` (which permits
  // Domain), so we drop its auto prefix (`useSecureCookies: false`) and set
  // Secure + the names ourselves. (Browsers allow Secure cookies on
  // `http://localhost`, so local dev still works.)
  advanced: {
    useSecureCookies: false,
    defaultCookieAttributes: { secure: true, sameSite: "lax", path: "/" },
    cookies: {
      session_token: { name: SESSION_TOKEN_COOKIE },
      session_data: { name: "__Host-grok-auth.session_data" },
      account_data: { name: "__Host-grok-auth.account_data" },
      dont_remember: { name: "__Host-grok-auth.dont_remember" },
    },
  },

  plugins: [
    // Gate identity and bearer tokens stay available in the workspace and on a
    // local machine. A hosted app does not load them.
    ...(hosted ? [] : [gateIdentitySessions()]),

    // One genericOAuth provider per upstream (when auth is on), all federating
    // to the broker with the SAME client and differing only by the `idp` hint.
    ...(grokOAuthPlugin ? [grokOAuthPlugin] : []),

    // Accept `Authorization: Bearer <session-token>` as an alternative to the
    // cookie. Needed for the LIVE PREVIEW: the app runs in an embedded iframe
    // where cookies are partitioned, so after popup sign-in it authenticates with
    // a bearer token instead (see `client.ts` / the `auth` skill). The hook only
    // fires when an Authorization header is present, so the cookie path
    // (deployed apps) is unaffected.
    ...(hosted ? [] : [bearer()]),

    // Two-step sign-in for operators who enroll. Defaults stay: code length,
    // backup codes, and account lockout. The cookie bridge must stay last.
    twoFactor({ issuer: "Chapter Book" }),

    // Bridges Better Auth's Set-Cookie into TanStack Start responses. MUST be
    // last so it runs after every other plugin's hooks.
    tanstackStartCookies(),
  ],
});

export function readSessionToken(): string | null {
  return getCookie(SESSION_TOKEN_COOKIE) ?? null;
}

// Re-exported for convenience; the array lives in the dependency-free
// `providers.ts` so the client can import it too.
export { GROK_PROVIDERS } from "./providers";
