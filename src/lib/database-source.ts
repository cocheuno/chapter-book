import { neonEndpointId, sameNeonEndpoint } from "../../scripts/migration-plan.mjs";

/** Where queries run. A hosted deployment with no database URL must not open PGLite. */
export type DatabaseSource = "neon" | "missing" | "pglite" | "refused";

/** A preview that would read or write production stops before any connection. */
export const PREVIEW_DATABASE_REFUSED = "This preview is not connected to a preview database.";

function blank(value: string | undefined): boolean {
  return (value ?? "").trim() === "";
}

/**
 * Neon when a database URL is set. Missing on a hosted deployment with no URL.
 * Otherwise PGLite. A preview with a URL is refused unless that URL and
 * `productionEndpoint` are two different Neon endpoints.
 */
export function databaseSource(input: {
  databaseUrl: string | undefined;
  vercelEnv: string | undefined;
  productionEndpoint?: string | undefined;
}): DatabaseSource {
  if (!blank(input.databaseUrl)) {
    if (input.vercelEnv === "preview") {
      const production = neonEndpointId(input.productionEndpoint);
      const target = neonEndpointId(input.databaseUrl);
      if (production === null || target === null || sameNeonEndpoint(target, production)) {
        return "refused";
      }
    }
    return "neon";
  }
  if (!blank(input.vercelEnv)) return "missing";
  return "pglite";
}
