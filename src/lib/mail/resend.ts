/** One message for the provider. `text` only: the book's mail is plain text. */
export type OutgoingMail = {
  from: string;
  to: string;
  replyTo: string | null;
  subject: string;
  text: string;
  outboxId: string;
  idempotencyKey: string;
};

/**
 * sent: the provider accepted it.
 * retry: this message may work later. `unsure` when it may have been delivered anyway.
 * failed: this message will never work as it is.
 * setup: nothing will send until a person fixes the key or the domain.
 * paused: the provider's limit was reached.
 */
export type SendResult =
  | { kind: "sent"; id: string }
  | { kind: "retry"; error: string; unsure: boolean }
  | { kind: "failed" | "setup"; error: string }
  | { kind: "paused"; error: string; waitMinutes: number };

const ENDPOINT = "https://api.resend.com/emails";
const TIMEOUT_MS = 5000;

function clip(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

function field(body: unknown, key: string): string {
  if (!body || typeof body !== "object") return "";
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

/** What a response from the provider means for the message and for the rest of the queue. */
export function readSendResponse(status: number, body: unknown, retryAfter: string | null): SendResult {
  if (status >= 200 && status < 300) {
    const id = field(body, "id");
    return id ? { kind: "sent", id } : { kind: "retry", error: "The mail service sent no message id.", unsure: true };
  }
  const name = field(body, "name");
  const error = clip(field(body, "message") || name || `The mail service answered ${status}.`);
  // The service lists a bad key under 400 as well as 401.
  if (status === 401 || status === 403 || (status === 400 && /api[ _-]?key/i.test(error))) return { kind: "setup", error };
  if (status === 429) {
    if (name === "daily_quota_exceeded" || name === "monthly_quota_exceeded") {
      return { kind: "paused", error, waitMinutes: 60 };
    }
    const seconds = Number(retryAfter);
    return { kind: "paused", error, waitMinutes: Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds / 60)) : 1 };
  }
  if (status >= 500 || status === 408) return { kind: "retry", error, unsure: true };
  if (status === 409 && name === "concurrent_idempotent_requests") return { kind: "retry", error, unsure: true };
  if (status === 409 && name === "resource_locked") return { kind: "retry", error, unsure: false };
  return { kind: "failed", error };
}

export async function sendWithResend(apiKey: string, mail: OutgoingMail): Promise<SendResult> {
  let response: Response;
  let body: unknown = null;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "idempotency-key": mail.idempotencyKey,
        "user-agent": "chapter-book",
      },
      body: JSON.stringify({
        from: mail.from,
        to: [mail.to],
        ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
        subject: mail.subject,
        text: mail.text,
        tags: [{ name: "outbox_id", value: mail.outboxId }],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await response.json().catch(() => null);
  } catch {
    return { kind: "retry", error: "The mail service did not answer.", unsure: true };
  }
  return readSendResponse(response.status, body, response.headers.get("retry-after"));
}
