import { formatCents } from "./pricing.ts";

export type ConfirmationCopy = {
  purchaserName: string;
  eventTitle: string;
  code: string;
  names: string[];
  whenLabel: string | null;
  location: string | null;
  pageUrl: string;
  contactLine: string | null;
  status: string;
  totalCents: number;
  payUrl: string | null;
  holdUntil: string | null;
};

export const ALREADY_PAID_LINE =
  "We will email you a receipt when we receive your payment. If you have already paid, please do not pay again.";

function placeLines(whenLabel: string | null, location: string | null): string[] {
  return [whenLabel, location].filter((line): line is string => Boolean(line?.trim()));
}

/** The text staff copy from the desk. A pending registration says payment is still due. */
export function confirmationText(input: ConfirmationCopy): string {
  const lines = [`Hello ${input.purchaserName},`, ""];
  if (input.status === "pending") {
    lines.push(
      `We have your registration for ${input.eventTitle}. It is not complete until payment is received.`,
      `Code: ${input.code}`,
      "",
      "Attendees:",
      ...input.names,
      "",
      `Amount due: ${formatCents(input.totalCents)}`,
    );
    if (input.payUrl?.trim()) lines.push(`Pay online: ${input.payUrl.trim()}`);
    if (input.holdUntil?.trim()) lines.push(`Pay by ${input.holdUntil.trim()} to keep your place.`);
    // This can arrive after someone has paid. True for a card, a check, and cash alike.
    lines.push("", ALREADY_PAID_LINE);
  } else {
    lines.push(
      `You're registered for ${input.eventTitle}.`,
      `Code: ${input.code}`,
      "",
      "Attendees:",
      ...input.names,
    );
  }
  const place = placeLines(input.whenLabel, input.location);
  if (place.length) lines.push("", ...place);
  lines.push("", `Your registration page: ${input.pageUrl}`);
  if (input.contactLine?.trim()) lines.push("", input.contactLine.trim());
  return lines.join("\n");
}

export function confirmationSubject(status: string, eventTitle: string): string {
  if (status === "pending") return `Complete your registration: ${eventTitle}`;
  return `You're registered: ${eventTitle}`;
}

/** The registration page link inside a stored confirmation. Only its hash is kept elsewhere. */
export function pageUrlFromConfirmation(text: string | null | undefined): string | null {
  return /^Your registration page: (https?:\/\/\S+)$/m.exec(text ?? "")?.[1] ?? null;
}

export type PaymentMethod = "stripe" | "check" | "cash";

function paidBy(method: PaymentMethod, checkNumber: string | null): string {
  if (method === "check") return checkNumber?.trim() ? `Check, number ${checkNumber.trim()}` : "Check";
  return method === "cash" ? "Cash" : "Card, through Stripe";
}

/** One email for a payment: thank you, receipt, registration, and the event's public details. */
export function paymentReceivedText(input: {
  purchaserName: string;
  amountCents: number;
  method: PaymentMethod;
  checkNumber: string | null;
  paymentId: string | null;
  paidOn: string;
  chapterName: string | null;
  eventTitle: string;
  code: string;
  attendees: { name: string; tickets: string[] }[];
  whenLabel: string | null;
  location: string | null;
  contactLine: string | null;
  pageUrl?: string | null;
  /** From conferenceLines. Empty when the public page could not be read. */
  conference: string[];
}): string {
  const lines = [
    `Hello ${input.purchaserName},`,
    "",
    `Thank you for registering for ${input.eventTitle}. We received your payment of ${formatCents(input.amountCents)}, and you're registered. We look forward to seeing you.`,
    "",
    "PAYMENT RECEIPT",
    "",
    `Received from: ${input.purchaserName}`,
    `Amount paid: ${formatCents(input.amountCents)}`,
    `Date: ${input.paidOn}`,
    `Paid by: ${paidBy(input.method, input.checkNumber)}`,
  ];
  if (input.paymentId) lines.push(`Payment ID: ${input.paymentId}`);
  lines.push(`For: ${input.eventTitle}, registration ${input.code}`);
  if (input.chapterName?.trim()) lines.push(`Received by: ${input.chapterName.trim()}`);
  lines.push(
    "",
    "YOUR REGISTRATION",
    "",
    `Code: ${input.code}`,
    ...input.attendees.map((person) =>
      person.tickets.length ? `${person.name}: ${person.tickets.join(", ")}` : person.name,
    ),
  );
  if (!input.conference.length) lines.push(...placeLines(input.whenLabel, input.location));
  lines.push(
    input.pageUrl
      ? `Your registration page: ${input.pageUrl}`
      : "Your registration page is the link in your first message.",
  );
  if (input.conference.length) lines.push("", ...input.conference);
  if (input.contactLine?.trim()) lines.push("", `Questions: ${input.contactLine.trim()}`);
  return lines.join("\n");
}

export function paymentReceivedSubject(eventTitle: string): string {
  return `You're registered, and your receipt: ${eventTitle}`;
}
