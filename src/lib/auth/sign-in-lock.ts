import type { Sql } from "@/lib/db";
import { recordAudit } from "@/lib/crm/audit";
import { ipKey } from "@/lib/crm/operator-rules";
import { SIGN_IN_LOCK_FAILURES, SIGN_IN_LOCK_MINUTES } from "./sign-in-lock-rules";

/** A keyed hash. The email itself is never stored. */
export function signInLockKey(email: string): string {
  return `signin-fail:${ipKey(email.trim().toLowerCase())}`;
}

export async function readSignInLock(
  sql: Sql,
  key: string,
): Promise<{ count: number; windowStart: Date | string | null } | null> {
  const rows = await sql<{ count: number | string; window_start: Date | string | null }>`
    select count, window_start from public_throttle where key = ${key}
  `;
  const row = rows[0];
  if (!row) return null;
  const count = Number(row.count);
  return { count: Number.isFinite(count) ? count : 0, windowStart: row.window_start };
}

/** Count one wrong password. A window older than 15 minutes starts over at 1. */
export async function recordSignInFailure(sql: Sql, key: string): Promise<number> {
  const rows = await sql<{ count: number | string }>`
    insert into public_throttle (key, window_start, count) values (${key}, now(), 1)
    on conflict (key) do update set
      count = case when public_throttle.window_start < now() - interval '15 minutes' then 1 else public_throttle.count + 1 end,
      window_start = case when public_throttle.window_start < now() - interval '15 minutes' then now() else public_throttle.window_start end
    returning count
  `;
  const count = Number(rows[0]?.count ?? 0);
  return Number.isFinite(count) ? count : 0;
}

export async function clearSignInFailures(sql: Sql, key: string): Promise<void> {
  await sql`delete from public_throttle where key = ${key}`;
}

/**
 * The tenth wrong password. An address with no chapter membership writes no audit row,
 * so the answer never reveals which emails are operators.
 */
export async function noteSignInLocked(sql: Sql, email: string): Promise<void> {
  console.warn("Sign-in locked after repeated wrong passwords.");
  const rows = await sql<{ user_id: string; chapter_id: string }>`
    select u.id as user_id, m.chapter_id
    from chapter_members m
    join chapters c on c.id = m.chapter_id
    join "user" u on u.id = m.user_id
    where lower(u.email) = ${email.trim().toLowerCase()}
    limit 1
  `;
  const row = rows[0];
  if (!row) return;
  await recordAudit(sql, {
    chapterId: row.chapter_id,
    actor: "public",
    action: "sign_in_locked",
    entity: "user",
    entityId: row.user_id,
    detail: { failures: SIGN_IN_LOCK_FAILURES, minutes: SIGN_IN_LOCK_MINUTES },
  });
}
