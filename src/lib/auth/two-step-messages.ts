import { SIGN_IN_LOCKED_CODE, SIGN_IN_LOCKED_MESSAGE } from "./sign-in-lock-rules.ts";

export const SIGN_IN_LIMIT_MESSAGE = "Too many attempts. Wait a minute and try again.";
export const WRONG_CODE_MESSAGE = "That code is not right. Try again.";
export const LOCKED_CODE_MESSAGE = "Too many wrong codes. Wait a few minutes and try again.";

type AuthFailure = {
  status?: number;
  statusCode?: number;
  code?: string;
  message?: string;
};

function statusOf(error: AuthFailure | null | undefined): number | undefined {
  if (!error) return undefined;
  if (typeof error.status === "number") return error.status;
  if (typeof error.statusCode === "number") return error.statusCode;
  return undefined;
}

/** Fixed sentence for a refused email sign-in. A 429 is the sign-in limit. */
export function signInErrorMessage(error: AuthFailure | null | undefined, fallback = "Could not sign in"): string {
  if (error?.code === SIGN_IN_LOCKED_CODE) return SIGN_IN_LOCKED_MESSAGE;
  if (statusOf(error) === 429) return SIGN_IN_LIMIT_MESSAGE;
  return error?.message || fallback;
}

/** Fixed sentences for a refused authenticator or backup code. */
export function twoStepCodeMessage(error: AuthFailure | null | undefined): string {
  const locked =
    error?.code === "ACCOUNT_TEMPORARILY_LOCKED" ||
    (error?.message ?? "").toLowerCase().includes("temporarily locked");
  return locked ? LOCKED_CODE_MESSAGE : WRONG_CODE_MESSAGE;
}
