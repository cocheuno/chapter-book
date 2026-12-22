import type { Sql } from "@/lib/db";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Drop sign-in rows that are no longer needed.
 * Better Auth writes `"rateLimit"."lastRequest"` with `Date.now()`, so that column is milliseconds.
 * A session or verification row is removed only after `"expiresAt"` is already a day in the past.
 */
export async function purgeStaleSignInRows(sql: Sql): Promise<{
  rateLimit: number;
  session: number;
  verification: number;
}> {
  const cutoff = Date.now() - DAY_MS;
  const rateLimit = await sql<{ id: string }>`
    delete from "rateLimit"
    where "lastRequest" < ${cutoff}
    returning "id"
  `;
  const session = await sql<{ id: string }>`
    delete from "session"
    where "expiresAt" < now() - interval '1 day'
    returning "id"
  `;
  const verification = await sql<{ id: string }>`
    delete from "verification"
    where "expiresAt" < now() - interval '1 day'
    returning "id"
  `;
  await sql`
    delete from public_throttle
    where key like 'signin-fail:%' and window_start < now() - interval '1 day'
  `;
  return {
    rateLimit: rateLimit.length,
    session: session.length,
    verification: verification.length,
  };
}
