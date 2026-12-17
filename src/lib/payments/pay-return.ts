/** Remembers, in the buyer's browser only, which registration they were paying. Nothing is written on the server. */

export const PAY_RETURN_KEY = "scs-pay-return";

export const PAY_RETURN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const CLOCK_SKEW_MS = 5 * 60 * 1000;

const TOKEN = /^[A-Za-z0-9_-]{16,200}$/;

const MANAGE_TOKEN = /\/r\/([A-Za-z0-9_-]{16,200})(?:[?#].*)?$/;

export function payReturnValue(token: string, nowMs: number): string | null {
  if (!TOKEN.test(token)) return null;
  return JSON.stringify({ token, at: nowMs });
}

export function payReturnToken(raw: string | null, nowMs: number): string | null {
  try {
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const token = "token" in parsed ? parsed.token : undefined;
    const at = "at" in parsed ? parsed.at : undefined;
    if (typeof token !== "string" || !TOKEN.test(token)) return null;
    if (typeof at !== "number" || !Number.isFinite(at)) return null;
    if (nowMs - at > PAY_RETURN_MAX_AGE_MS) return null;
    if (at > nowMs + CLOCK_SKEW_MS) return null;
    return token;
  } catch {
    return null;
  }
}

export function manageTokenFromUrl(url: string): string | null {
  return MANAGE_TOKEN.exec(url)?.[1] ?? null;
}

export function paidSearch(search: Record<string, unknown>): { paid?: 1 } {
  if (search.paid === 1 || search.paid === "1") return { paid: 1 };
  return {};
}
