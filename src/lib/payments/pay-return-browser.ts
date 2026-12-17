import { PAY_RETURN_KEY, payReturnToken, payReturnValue } from "./pay-return.ts";

export function rememberPayReturn(token: string): void {
  try {
    const value = payReturnValue(token, Date.now());
    if (value) window.localStorage.setItem(PAY_RETURN_KEY, value);
  } catch {
    /* storage blocked: ignore */
  }
}

export function takePayReturn(): string | null {
  try {
    const raw = window.localStorage.getItem(PAY_RETURN_KEY);
    window.localStorage.removeItem(PAY_RETURN_KEY);
    return payReturnToken(raw, Date.now());
  } catch {
    return null;
  }
}
