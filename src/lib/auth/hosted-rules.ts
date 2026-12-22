/**
 * A hosted app is a Vercel deployment or any process with a public auth origin.
 * The workspace preview and a local machine leave both values blank.
 */

export function isHosted(input: { vercelEnv?: string; betterAuthUrl?: string }): boolean {
  return (input.vercelEnv ?? "").trim() !== "" || (input.betterAuthUrl ?? "").trim() !== "";
}

/** A hosted deployment reads every session from the database. Local and preview keep the cookie cache. */
export function sessionCookieCacheEnabled(hosted: boolean): boolean {
  return !hosted;
}

/**
 * Whether an admin must set up two-step sign-in before using the book.
 * `on` and `off` win. Any other flag is required only on production.
 */
export function twoFactorRequired(input: { vercelEnv?: string; flag?: string }): boolean {
  const flag = (input.flag ?? "").trim().toLowerCase();
  if (flag === "on") return true;
  if (flag === "off") return false;
  return (input.vercelEnv ?? "").trim() === "production";
}

/**
 * Origins Better Auth may accept. Production trusts only its own origin.
 * Any other hosted deployment also trusts Vercel preview hosts.
 * A process that is not hosted keeps the workspace and local list.
 */
export function trustedOriginsFor(input: {
  hosted: boolean;
  vercelEnv?: string;
  explicitBaseURL?: string;
  localDevOrigins: readonly string[];
  previewAllowedHosts: readonly string[];
}): string[] {
  const base = (input.explicitBaseURL ?? "").trim();
  if (input.hosted) {
    if ((input.vercelEnv ?? "").trim() === "production") return base ? [base] : [];
    return base ? [base, "https://*.vercel.app"] : ["https://*.vercel.app"];
  }
  if (base) return [base, "https://*.vercel.app", ...input.localDevOrigins];
  return [
    ...input.previewAllowedHosts,
    ...input.previewAllowedHosts.flatMap((host) => [`https://${host}`, `http://${host}`]),
    "https://*.vercel.app",
    ...input.localDevOrigins,
  ];
}
