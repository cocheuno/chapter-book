#!/usr/bin/env node
/**
 * Fail a hosted build that is missing a variable it cannot run without.
 * Prints names only. A local or workspace build (no VERCEL_ENV) is left alone.
 */
import { isMainModule } from "./with-app-env.mjs";

/**
 * @param {{ vercelEnv?: string, databaseUrl?: string, betterAuthSecret?: string, betterAuthUrl?: string }} input
 * @returns {string[]}
 */
export function missingHostVariables(input) {
  const vercelEnv = String(input.vercelEnv ?? "").trim();
  if (vercelEnv === "") return [];
  const missing = [];
  if (String(input.databaseUrl ?? "").trim() === "") missing.push("DATABASE_URL");
  if (String(input.betterAuthSecret ?? "").trim() === "") missing.push("BETTER_AUTH_SECRET");
  if (vercelEnv === "production" && String(input.betterAuthUrl ?? "").trim() === "") {
    missing.push("BETTER_AUTH_URL");
  }
  return missing;
}

if (isMainModule(import.meta.url)) {
  const missing = missingHostVariables({
    vercelEnv: process.env.VERCEL_ENV,
    databaseUrl: process.env.DATABASE_URL,
    betterAuthSecret: process.env.BETTER_AUTH_SECRET,
    betterAuthUrl: process.env.BETTER_AUTH_URL,
  });
  for (const name of missing) console.log(name);
  if (missing.length > 0) process.exit(1);
}
