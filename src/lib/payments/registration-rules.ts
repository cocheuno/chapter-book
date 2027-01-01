import { paymentLinkError } from "./payment-link-rules.ts";
import { ticketOnSale } from "./pricing.ts";

export const MAX_ATTENDEES = 10;

/** Attempts per IP per hour. The server stores a hash of the address, not the address. */
export const THROTTLE_LIMIT = 10;

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export type RegistrationAttendeeInput = {
  givenName: string;
  familyName: string;
  email?: string;
  under18: boolean;
  /** Ticked on the form when the event has no guardian consent text. */
  adultConfirmed?: boolean;
  admissionId: string;
  addOnIds: string[];
};

export type RegistrationPlanInput = {
  attendees: RegistrationAttendeeInput[];
};

export type CatalogTicket = {
  id: string;
  kind: string;
  name: string;
  price_cents: number;
  for_minors: boolean;
  needs_code: boolean;
  active: boolean;
  sales_start: string | null;
  sales_end: string | null;
  partIds: string[];
  payment_link?: string | null;
  affiliation_prompt?: string | null;
  person_role?: string | null;
};

export type CatalogPart = {
  id: string;
  title: string;
  capacity: number | null;
  held: number;
  taken: number;
};

export type RegistrationCatalog = {
  tickets: CatalogTicket[];
  parts: CatalogPart[];
};

export type RegistrationLine = {
  attendeeIndex: number;
  ticketId: string;
  priceCents: number;
};

export type RegistrationPlan =
  | { ok: true; lines: RegistrationLine[]; totalCents: number; partNeeds: Record<string, number> }
  | { ok: false; error: string };

function blank(value: string | null | undefined): boolean {
  return (value ?? "").trim() === "";
}

export const ADULTS_ONLY_MESSAGE =
  "Registration is for adults only. Confirm that each person is 18 or older.";

/** Decide whether a free registration can be taken, or the first reason it cannot. */
export function planRegistration(
  input: RegistrationPlanInput,
  catalog: RegistrationCatalog,
  now: Date,
  options?: { guardianConsent?: boolean },
): RegistrationPlan {
  const attendees = input.attendees ?? [];
  if (attendees.length < 1 || attendees.length > MAX_ATTENDEES) {
    return { ok: false, error: "Add between 1 and 10 people." };
  }
  if (attendees.some((person) => blank(person.givenName) || blank(person.familyName))) {
    return { ok: false, error: "Enter each person's first and last name." };
  }
  const guardianConsent = options?.guardianConsent === true;
  if (attendees.some((person) => person.under18) && !guardianConsent) {
    return { ok: false, error: "Registration for students under 18 is not open yet." };
  }
  if (!guardianConsent && attendees.some((person) => person.adultConfirmed !== true)) {
    return { ok: false, error: ADULTS_ONLY_MESSAGE };
  }

  const tickets = new Map(catalog.tickets.map((ticket) => [ticket.id, ticket]));
  const admissions = attendees.map((person) => tickets.get(person.admissionId));
  if (admissions.some((ticket) => !ticket || ticket.kind !== "admission")) {
    return { ok: false, error: "Choose a ticket for each person." };
  }

  const notOnSale = (ticket: CatalogTicket): boolean =>
    !ticket.active || !ticketOnSale(ticket, now) || ticket.needs_code;

  for (let index = 0; index < attendees.length; index += 1) {
    const ticket = admissions[index];
    const person = attendees[index];
    if (!ticket || !person) continue;
    if (ticket.for_minors && !person.under18) {
      return { ok: false, error: "That ticket is for students under 18." };
    }
    if (notOnSale(ticket)) return { ok: false, error: "That ticket is not available." };
  }

  for (const person of attendees) {
    const seen = new Set<string>();
    for (const addOnId of person.addOnIds) {
      const addOn = tickets.get(addOnId);
      if (!addOn || addOn.kind !== "add_on" || seen.has(addOnId)) {
        return { ok: false, error: "That ticket is not available." };
      }
      if (addOn.for_minors && !person.under18) {
        return { ok: false, error: "That ticket is for students under 18." };
      }
      if (notOnSale(addOn)) return { ok: false, error: "That ticket is not available." };
      seen.add(addOnId);
    }
  }

  const chosen: CatalogTicket[] = [];
  for (const person of attendees) {
    const admission = tickets.get(person.admissionId);
    if (admission) chosen.push(admission);
    for (const addOnId of person.addOnIds) {
      const addOn = tickets.get(addOnId);
      if (addOn) chosen.push(addOn);
    }
  }
  if (
    chosen.some(
      (ticket) => ticket.price_cents > 0 && paymentLinkError((ticket.payment_link ?? "").trim(), undefined),
    )
  ) {
    return { ok: false, error: "Online payment opens soon. Choose a free ticket for now." };
  }

  const knownParts = new Set(catalog.parts.map((part) => part.id));
  const partNeeds: Record<string, number> = {};
  const lines: RegistrationLine[] = [];
  attendees.forEach((person, attendeeIndex) => {
    const ids = [person.admissionId, ...person.addOnIds];
    const parts = new Set<string>();
    for (const ticketId of ids) {
      const ticket = tickets.get(ticketId);
      if (!ticket) continue;
      lines.push({ attendeeIndex, ticketId, priceCents: ticket.price_cents });
      for (const partId of ticket.partIds) {
        if (knownParts.has(partId)) parts.add(partId);
      }
    }
    for (const partId of parts) partNeeds[partId] = (partNeeds[partId] ?? 0) + 1;
  });

  for (const part of catalog.parts) {
    const need = partNeeds[part.id] ?? 0;
    if (need <= 0 || part.capacity == null) continue;
    if (part.taken + part.held + need > part.capacity) {
      return { ok: false, error: `${part.title} is full.` };
    }
  }

  const totalCents = lines.reduce((sum, line) => sum + line.priceCents, 0);
  return { ok: true, lines, totalCents, partNeeds };
}

/** `Ryy-XXXX`, four Crockford characters from the given bytes. */
export function registrationCode(year: number, bytes: Uint8Array): string {
  const yy = String(Math.abs(Math.trunc(year)) % 100).padStart(2, "0");
  let tail = "";
  for (let i = 0; i < 4; i += 1) tail += CROCKFORD[(bytes[i] ?? 0) % 32];
  return `R${yy}-${tail}`;
}

export function matchAttendee(
  typed: { email: string | null; givenName: string; familyName: string },
  byEmail: { id: string } | null,
  sameName: { id: string; email: string | null }[],
):
  | { action: "link"; personId: string; reason: "email" }
  | { action: "create"; possibleDuplicateOf: string | null } {
  if (byEmail) return { action: "link", personId: byEmail.id, reason: "email" };
  void typed;
  return { action: "create", possibleDuplicateOf: sameName[0]?.id ?? null };
}

function sameText(book: string | null | undefined, typed: string | null | undefined): boolean {
  return (book ?? "").trim().toLowerCase() === (typed ?? "").trim().toLowerCase();
}

/** Fields the visitor filled in that differ from the book. Null when nothing differs. */
export function reviewChanges(
  person: { given_name: string | null; family_name: string | null; dietary: string | null },
  typed: { givenName: string; familyName: string; dietary?: string | null },
): Record<string, { book: string | null; typed: string }> | null {
  const pairs: [string, string | null, string | null | undefined][] = [
    ["given_name", person.given_name, typed.givenName],
    ["family_name", person.family_name, typed.familyName],
    ["dietary", person.dietary, typed.dietary],
  ];
  const changes: Record<string, { book: string | null; typed: string }> = {};
  for (const [key, book, raw] of pairs) {
    const typedText = (raw ?? "").trim();
    if (!typedText || sameText(book, typedText)) continue;
    const bookText = (book ?? "").trim();
    changes[key] = { book: bookText ? bookText : null, typed: typedText };
  }
  return Object.keys(changes).length ? changes : null;
}

function keyPresent(value: string | undefined): boolean {
  return (value ?? "").trim() !== "";
}

/**
 * Both keys verify. One key is misconfigured.
 * No keys are misconfigured on Production and skipped everywhere else.
 * Callers pass `VERCEL_ENV` as `vercelEnv`.
 */
export function turnstileMode(
  env: { siteKey?: string; secretKey?: string },
  vercelEnv?: string | null,
): "skip" | "verify" | "misconfigured" {
  const site = keyPresent(env.siteKey);
  const secret = keyPresent(env.secretKey);
  if (site && secret) return "verify";
  if (site !== secret) return "misconfigured";
  return vercelEnv === "production" ? "misconfigured" : "skip";
}

/** True when this address has already used its attempts for the hour. */
export function throttleRefuses(count: number): boolean {
  return Number.isFinite(count) && count >= THROTTLE_LIMIT;
}

export const SUCCESS_LIMIT = 5;

/** True when this address has already registered enough times this hour. */
export function successRefuses(count: number): boolean {
  return Number.isFinite(count) && count >= SUCCESS_LIMIT;
}

export const PURCHASER_LIMIT = 3;

/** True when this purchaser email already has enough live registrations for the event. */
export function purchaserRefuses(count: number): boolean {
  return Number.isFinite(count) && count >= PURCHASER_LIMIT;
}

export const TOO_MANY_REGISTRATIONS =
  "This address has registered several times in the last hour. Please try again later, or contact the chapter.";

export const PURCHASER_LIMIT_MESSAGE =
  "This email already has several registrations for this event. Use the link on your confirmation page, or contact the chapter.";

const HONEYPOT_REFUSAL = "Please try again.";
const SPAM_CHECK_REFUSAL = "Please complete the check and try again.";

/** True only for the refusals that should count toward the hourly lock-out. */
export function countsAsFailure(message: string): boolean {
  return message === HONEYPOT_REFUSAL || message === SPAM_CHECK_REFUSAL || message === duplicateRegistrationMessage();
}

export function agreementsAccepted(latestIds: string[], acceptedIds: string[]): boolean {
  const accepted = new Set(acceptedIds);
  return latestIds.every((id) => accepted.has(id));
}

const DUPLICATE_EMAIL = "Two people have the same email. Leave the email blank for the second person.";
const DUPLICATE_NAME = "The same person is listed twice.";

export const AGREEMENT_TEXT_UPDATED =
  "The agreement text was updated. Please read it again and submit.";

/** The refusal when two people in one submission share an email or a name. Null when they are distinct. */
export function duplicateAttendees(
  attendees: readonly {
    email?: string | null;
    givenName?: string | null;
    familyName?: string | null;
  }[],
): string | null {
  const emails = new Set<string>();
  const names = new Set<string>();
  for (const person of attendees) {
    const email = (person.email ?? "").trim().toLowerCase();
    if (email) {
      if (emails.has(email)) return DUPLICATE_EMAIL;
      emails.add(email);
    }
    const given = (person.givenName ?? "").trim().toLowerCase();
    const family = (person.familyName ?? "").trim().toLowerCase();
    const name = `${given}\n${family}`;
    if (names.has(name)) return DUPLICATE_NAME;
    names.add(name);
  }
  return null;
}

export const DEFAULT_HOLD_HOURS = 72;

/**
 * True when a pending registration is older than its hold.
 * A null hold means 72 hours. A registration exactly that old has not lapsed.
 * SQL twin, for a pending row: created_at + (coalesce(hold_hours, 72) * interval '1 hour') < now().
 */
export function holdLapsed(
  createdAt: Date | string | null | undefined,
  now: Date | string,
  holdHours: number | null | undefined,
): boolean {
  if (createdAt == null || createdAt === "") return false;
  const created = createdAt instanceof Date ? createdAt.getTime() : Date.parse(String(createdAt));
  const current = now instanceof Date ? now.getTime() : Date.parse(String(now));
  if (!Number.isFinite(created) || !Number.isFinite(current)) return false;
  const hours = holdHours == null ? DEFAULT_HOLD_HOURS : holdHours;
  if (!Number.isFinite(hours) || hours < 0) return false;
  return current - created > hours * 60 * 60 * 1000;
}

/** Created time plus the hold. A null hold means 72 hours. Null when the input cannot be read. */
export function holdDeadline(
  createdAt: Date | string | null | undefined,
  holdHours: number | null | undefined,
): Date | null {
  if (createdAt == null || createdAt === "") return null;
  const created = createdAt instanceof Date ? createdAt.getTime() : Date.parse(String(createdAt));
  if (!Number.isFinite(created)) return null;
  const hours = holdHours == null ? DEFAULT_HOLD_HOURS : holdHours;
  if (!Number.isFinite(hours) || hours < 0) return null;
  return new Date(created + hours * 60 * 60 * 1000);
}

/** The hold deadline as a person would read it in the chapter's time zone. */
export function holdUntilLabel(deadline: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(deadline);
}

/** Guest status to write when a registration lets go of the seat. */
export function restoredGuestStatus(priorStatus: string | null, createdParticipation: boolean): string {
  if (createdParticipation) return "declined";
  const prior = (priorStatus ?? "").trim();
  return prior || "declined";
}

export type ClosedTicket = "refunded" | "cancelled" | "not paid in time";

/** Why a registered ticket no longer admits anyone, or null while it still does. */
export function closedTicket(ticket: { status: string; cancelled: boolean }): ClosedTicket | null {
  if (ticket.status === "refunded") return "refunded";
  if (ticket.status === "expired") return "not paid in time";
  return ticket.cancelled || ticket.status === "cancelled" ? "cancelled" : null;
}

/**
 * A closed ticket stops check-in. Two people are still let through: someone staff have on the
 * guest list as attending without the ticket, and someone who was already checked in.
 */
export function closedTicketStops(closed: ClosedTicket | null, guestStatus: string | null): boolean {
  return closed !== null && guestStatus !== "attending" && guestStatus !== "attended";
}

export function duplicateRegistrationMessage(): string {
  return "This person may already be registered for this event. Use the link on your confirmation page, or contact the chapter.";
}

/** True only while a registration can still take a payment. */
export function payableStatus(status: string): boolean {
  return status === "pending" || status === "expired";
}

/** Desk note when money arrives after the hold was released. */
export function paidAfterExpiryNote(overCapacity: boolean): string {
  return overCapacity ? "Paid after hold expired. Over capacity." : "Paid after hold expired.";
}

/**
 * Null when every sent id is still the current text.
 * Agreement ids are current when each one is the latest id of a shown kind.
 * The consent id is the guardian kind, and it is required when a minor is included.
 */
export function shownTextMismatch(input: {
  currentAgreementIds: readonly string[];
  currentConsentId: string | null;
  sentAgreementIds: readonly string[];
  sentConsentId?: string | null;
  consentRequired: boolean;
}): string | null {
  const current = new Set(input.currentAgreementIds);
  if (input.sentAgreementIds.some((id) => !current.has(id))) return AGREEMENT_TEXT_UPDATED;
  const sentConsent = input.sentConsentId ?? null;
  if (input.consentRequired) {
    if (!input.currentConsentId || sentConsent !== input.currentConsentId) return AGREEMENT_TEXT_UPDATED;
  } else if (sentConsent && sentConsent !== input.currentConsentId) {
    return AGREEMENT_TEXT_UPDATED;
  }
  return null;
}
