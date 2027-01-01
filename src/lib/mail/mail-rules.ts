import { holdLapsed } from "../payments/registration-rules.ts";

/** Whether the book may hand mail to a provider, and the reason when it may not. */
export type MailSwitch = { on: true; apiKey: string } | { on: false; reason: "preview" | "setup"; missing: string[] };

function trimmed(value: string | undefined): string {
  return (value ?? "").trim();
}

/**
 * Mail leaves the book only on Production, with the provider named and its key set.
 * A Preview or a local copy can hold real addresses, so it never sends,
 * whatever keys it has.
 */
export function mailSwitch(env: {
  VERCEL_ENV?: string;
  MAIL_PROVIDER?: string;
  RESEND_API_KEY?: string;
}): MailSwitch {
  if (trimmed(env.VERCEL_ENV) !== "production") return { on: false, reason: "preview", missing: [] };
  const missing: string[] = [];
  if (trimmed(env.MAIL_PROVIDER).toLowerCase() !== "resend") missing.push("MAIL_PROVIDER");
  const apiKey = trimmed(env.RESEND_API_KEY);
  if (!apiKey) missing.push("RESEND_API_KEY");
  if (missing.length) return { on: false, reason: "setup", missing };
  return { on: true, apiKey };
}

const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

export function mailAddress(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  return ADDRESS.test(text) ? text : null;
}

/** `"Name" <address>`, or the bare address when there is no name. Null when the address is unusable. */
export function fromHeader(name: string | null | undefined, address: string | null | undefined): string | null {
  const email = mailAddress(address);
  if (!email) return null;
  const label = (name ?? "")
    .replace(/[\p{Cc}"\\<>]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return label ? `"${label}" <${email}>` : email;
}

export type MailFacts = {
  templateKey: string | null;
  registrationId: string | null;
  registrationStatus: string | null;
  registeredAt: Date | string | null;
  holdHours: number | null;
  eventEndsAt: Date | string | null;
};

const AFTER_EVENT_MS = 24 * 60 * 60 * 1000;

/**
 * Why a stored message no longer matches its registration. Null when it is still true.
 * Checked when an operator releases held mail, and again just before anything is sent.
 */
export function staleMailReason(facts: MailFacts, now: Date): string | null {
  if (facts.templateKey !== "registration_confirmation" && facts.templateKey !== "registration_paid") return null;
  const status = facts.registrationStatus;
  if (!facts.registrationId || !status) return "The registration is gone.";
  if (status === "cancelled") return "The registration was cancelled.";
  if (status === "refunded") return "The registration was refunded.";
  if (status === "expired") return "The registration's hold ended.";
  if (facts.templateKey === "registration_paid") {
    if (status !== "paid") return "The registration is not marked paid.";
  } else if (status === "paid") {
    return "It asks for a payment that has been made.";
  } else if (status === "pending" && holdLapsed(facts.registeredAt, now, facts.holdHours)) {
    return "Its payment deadline has passed.";
  }
  if (facts.eventEndsAt != null) {
    const ends = new Date(facts.eventEndsAt).getTime();
    if (Number.isFinite(ends) && now.getTime() - ends > AFTER_EVENT_MS) return "The event is over.";
  }
  return null;
}

export const MAX_MAIL_ATTEMPTS = 5;

const RETRY_MINUTES = [5, 30, 120, 720];

/** Minutes to wait after the given attempt number (the first is 1). Null when there are no more attempts. */
export function retryMinutes(attempt: number): number | null {
  if (attempt >= MAX_MAIL_ATTEMPTS) return null;
  return RETRY_MINUTES[Math.max(0, attempt - 1)] ?? null;
}

/** The service forgets a key after 24 hours. Stop an hour before that. */
const KEY_HOURS = 23;

export const MAY_BE_DELIVERED = "It may have been delivered. Ask the person before sending it again.";

/**
 * True when an earlier send never got an answer and a new one could deliver a second copy:
 * the key has changed, or is too old for the mail service to recognize.
 */
export function mightSendTwice(
  earlier: { key: string | null; at: Date | string | null },
  key: string,
  now: Date,
): boolean {
  if (!earlier.key) return false;
  if (earlier.key !== key || earlier.at == null) return true;
  const at = new Date(earlier.at).getTime();
  return !Number.isFinite(at) || now.getTime() - at > KEY_HOURS * 60 * 60 * 1000;
}

const TEMPLATE_LABELS: Record<string, string> = {
  registration_confirmation: "Registration confirmation",
  registration_paid: "Receipt and event details",
  operator_test: "Test message",
};

export function mailTemplateLabel(key: string | null): string {
  return (key && TEMPLATE_LABELS[key]) || "Message";
}

/** The line under a registration on the desk. Null when there is nothing to say. */
export function confirmationLabel(status: string | null): string | null {
  switch (status) {
    case "held":
      return "Held — not sent";
    case "queued":
    case "sending":
      return "Email waiting to send";
    case "sent":
      return "Emailed";
    case "failed":
      return "Email not sent — see Mail";
    case "bounced":
      return "Email bounced — check the address";
    default:
      return null;
  }
}
