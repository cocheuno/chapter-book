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
  "If you have already paid, please do not pay again. We will email you once your payment is recorded.";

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
    // This can arrive late, and an online payment shows here only once staff record it.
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

/** Sent when the desk records the payment. */
export function paymentReceivedText(input: {
  purchaserName: string;
  amountCents: number;
  eventTitle: string;
  code: string;
  names: string[];
  whenLabel: string | null;
  location: string | null;
  contactLine: string | null;
  pageUrl?: string | null;
}): string {
  const lines = [
    `Hello ${input.purchaserName},`,
    "",
    `We received your payment of ${formatCents(input.amountCents)} for ${input.eventTitle}. You're registered.`,
    `Code: ${input.code}`,
    "",
    "Attendees:",
    ...input.names,
  ];
  const place = placeLines(input.whenLabel, input.location);
  if (place.length) lines.push("", ...place);
  lines.push(
    "",
    input.pageUrl
      ? `Your registration page: ${input.pageUrl}`
      : "Your registration page is the link in your first message.",
  );
  if (input.contactLine?.trim()) lines.push("", input.contactLine.trim());
  return lines.join("\n");
}

export function paymentReceivedSubject(eventTitle: string): string {
  return `Payment received: ${eventTitle}`;
}
