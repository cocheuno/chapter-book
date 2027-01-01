import { sameSecret } from "../mail/webhook-rules.ts";
import { parseStripePaymentId } from "./payment-link-rules.ts";
import { formatCents } from "./pricing.ts";

const TOLERANCE_SECONDS = 5 * 60;

/**
 * Checks Stripe's signature: HMAC-SHA256 of `timestamp.body`, keyed with the whole signing secret.
 * While a secret is being changed the header carries one `v1` for each, and any one may match.
 * Every other entry in the header is ignored.
 */
export function stripeSigned(input: {
  header: string | null;
  body: string;
  secret: string | undefined;
  now: Date;
}): boolean {
  const secret = (input.secret ?? "").trim();
  if (!secret || !input.header) return false;
  let timestamp = "";
  const signatures: string[] = [];
  for (const entry of input.header.split(",")) {
    const cut = entry.indexOf("=");
    const name = entry.slice(0, cut).trim();
    const value = entry.slice(cut + 1).trim();
    if (name === "t") timestamp = value;
    if (name === "v1") signatures.push(value);
  }
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(input.now.getTime() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const expected = process
    .getBuiltinModule("node:crypto")
    .createHmac("sha256", secret)
    .update(`${timestamp}.${input.body}`)
    .digest("hex");
  return signatures.some((signature) => sameSecret(signature, expected));
}

export type StripePayment = {
  eventId: string;
  eventType: string;
  /** The registration code the pay link carried. Null when the payer did not come from the book. */
  code: string | null;
  paymentId: string | null;
  amountCents: number;
  currency: string;
};

/**
 * paid: money arrived through a payment page.
 * ignored: nothing for the book to do.
 * wrong_format: the endpoint was set up to send the short ("thin") form, which has no payment in it.
 */
export type StripeEventReading =
  | { kind: "paid"; payment: StripePayment }
  | { kind: "ignored" }
  | { kind: "wrong_format" };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 200) : "";
}

const PAID_EVENTS = ["checkout.session.completed", "checkout.session.async_payment_succeeded"];

export function readStripeEvent(payload: unknown, liveOnly: boolean): StripeEventReading {
  const event = record(payload);
  if (event.object === "v2.core.event") return { kind: "wrong_format" };
  const eventId = text(event.id);
  const eventType = text(event.type);
  if (!eventId || !PAID_EVENTS.includes(eventType)) return { kind: "ignored" };
  if (liveOnly && event.livemode !== true) return { kind: "ignored" };
  const session = record(record(event.data).object);
  // "unpaid" is a bank payment still on its way. Stripe sends the second event when it arrives.
  if (session.mode !== "payment" || session.payment_status === "unpaid") return { kind: "ignored" };
  const intent = session.payment_intent;
  const paymentId = text(typeof intent === "string" ? intent : record(intent).id);
  return {
    kind: "paid",
    payment: {
      eventId,
      eventType,
      code: text(session.client_reference_id).toUpperCase() || null,
      paymentId: parseStripePaymentId(paymentId)?.column === "stripe_payment_intent_id" ? paymentId : null,
      amountCents: Number.isInteger(session.amount_total) ? Number(session.amount_total) : 0,
      currency: text(session.currency).toLowerCase(),
    },
  };
}

/** Why a payment can't be recorded without a person looking at it, or null when it can. */
export function stripePaymentProblem(
  payment: StripePayment,
  registration: { status: string; totalCents: number; currency: string } | null,
): string | null {
  if (!payment.code) return "It has no registration code.";
  if (!registration) return "No registration has that code.";
  switch (registration.status) {
    case "pending":
    case "expired":
      break;
    case "paid":
      return "The registration was already paid, so this may be a second payment.";
    case "free":
      return "The registration is free.";
    case "cancelled":
      return "The registration was cancelled.";
    default:
      return "The registration was refunded.";
  }
  if (payment.currency !== (registration.currency || "usd").toLowerCase()) return "It is not in US dollars.";
  if (payment.amountCents !== registration.totalCents) {
    return `The registration's total is ${formatCents(registration.totalCents)}.`;
  }
  if (!payment.paymentId) return "It has no Stripe payment ID.";
  return null;
}

/** The task that asks someone to look. It names no person. */
export function stripeTaskTitle(payment: StripePayment, problem: string): string {
  const about = [payment.code, payment.paymentId].filter(Boolean).join(", ");
  return `Check a Stripe payment of ${formatCents(payment.amountCents)}${about ? ` (${about})` : ""}. ${problem}`;
}
