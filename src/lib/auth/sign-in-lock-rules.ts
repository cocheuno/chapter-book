export const SIGN_IN_LOCK_FAILURES = 10;
export const SIGN_IN_LOCK_MINUTES = 15;

export const SIGN_IN_LOCKED_CODE = "SIGN_IN_LOCKED";
export const SIGN_IN_LOCKED_MESSAGE =
  "Too many wrong passwords for this account. Wait 15 minutes and try again.";

const LOCK_MS = SIGN_IN_LOCK_MINUTES * 60 * 1000;

/** True only after 10 failures whose window started less than 15 minutes ago. */
export function signInLocked(input: {
  count: number;
  windowStart: Date | string | null;
  now: Date;
}): boolean {
  if (!Number.isFinite(input.count) || input.count < SIGN_IN_LOCK_FAILURES) return false;
  if (input.windowStart == null || input.windowStart === "") return false;
  if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) return false;
  const started =
    input.windowStart instanceof Date ? input.windowStart.getTime() : Date.parse(String(input.windowStart));
  if (!Number.isFinite(started)) return false;
  const age = input.now.getTime() - started;
  return age >= 0 && age < LOCK_MS;
}
