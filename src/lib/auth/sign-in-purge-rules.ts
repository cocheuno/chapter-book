/** One hour. A later call at 59 minutes waits; a call at 61 minutes runs. */
export const SIGN_IN_PURGE_INTERVAL_MS = 60 * 60 * 1000;

/** True on the first call (`lastRunAt` is 0) and again once an hour has passed. */
export function shouldPurgeStaleSignIns(lastRunAt: number, now: number): boolean {
  if (!lastRunAt) return true;
  return now - lastRunAt >= SIGN_IN_PURGE_INTERVAL_MS;
}
