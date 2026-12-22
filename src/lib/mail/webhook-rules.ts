function nodeCrypto(): typeof import("node:crypto") {
  return process.getBuiltinModule("node:crypto");
}

/** Constant-time comparison of two strings. */
export function sameSecret(left: string, right: string): boolean {
  const { createHash, timingSafeEqual } = nodeCrypto();
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

/** True when the request carries the schedule's secret. An unset secret refuses everyone. */
export function cronAllowed(authorization: string | null, secret: string | undefined): boolean {
  const expected = (secret ?? "").trim();
  if (expected.length < 16) return false;
  return sameSecret(authorization ?? "", `Bearer ${expected}`);
}

const TOLERANCE_SECONDS = 5 * 60;

/**
 * Checks a Svix signature, which is how Resend signs its events:
 * HMAC-SHA256 of `id.timestamp.body`, keyed with the base64 after `whsec_`.
 */
export function webhookSigned(input: {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  body: string;
  secret: string | undefined;
  now: Date;
}): boolean {
  const secret = (input.secret ?? "").trim();
  if (!secret || !input.id || !input.timestamp || !input.signature) return false;
  if (!/^\d+$/.test(input.timestamp)) return false;
  if (Math.abs(input.now.getTime() / 1000 - Number(input.timestamp)) > TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  if (key.length === 0) return false;
  const expected = nodeCrypto()
    .createHmac("sha256", key)
    .update(`${input.id}.${input.timestamp}.${input.body}`)
    .digest("base64");
  return input.signature.split(" ").some((part) => {
    const [version, value] = part.split(",");
    return version === "v1" && value !== undefined && sameSecret(value, expected);
  });
}

export type MailEvent = {
  kind: "bounced" | "failed" | "complained";
  messageId: string;
  outboxId: string | null;
  reason: string;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 300) : "";
}

/** Tags arrive as an object, or as a list of name and value pairs. */
function outboxTag(tags: unknown): string | null {
  if (Array.isArray(tags)) {
    const found = tags.map(record).find((tag) => tag.name === "outbox_id");
    return text(found?.value) || null;
  }
  return text(record(tags).outbox_id) || null;
}

/** The events the book acts on. Null for every other event. */
export function readMailEvent(payload: unknown): MailEvent | null {
  const event = record(payload);
  const data = record(event.data);
  const messageId = text(data.email_id);
  if (!messageId) return null;
  const base = { messageId, outboxId: outboxTag(data.tags) };
  switch (event.type) {
    case "email.bounced":
      return { ...base, kind: "bounced", reason: text(record(data.bounce).message) || "The address refused the message." };
    case "email.suppressed":
      return {
        ...base,
        kind: "bounced",
        reason: "The mail service no longer sends to this address, because of an earlier bounce or complaint.",
      };
    case "email.failed":
      return { ...base, kind: "failed", reason: text(record(data.failed).reason) || "The mail service could not send it." };
    case "email.complained":
      return { ...base, kind: "complained", reason: "The recipient marked it as spam." };
    default:
      return null;
  }
}
