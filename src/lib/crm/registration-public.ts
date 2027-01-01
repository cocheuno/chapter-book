import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { getSql, withSavepoint, withTransaction } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { appLinksOffered } from "./attendee-app-data";
import { recordAudit } from "./audit";
import { registrationOpen } from "./book-registration";
import {
  eventRegistrationOpen,
  recordThrottleFailure,
  recordThrottleHit,
  spamModeNow,
  throttleCount,
} from "./registration-gate";
import { calendarHref } from "./calendar-file";
import { eventWhenText, todayIn, whenLabelFor } from "./dates";
import { lowerEmail, nid } from "./ids";
import { loadMember } from "./member";
import { composePersonName, splitWalkupName } from "./names";
import { findPersonByEmail } from "./person-emails";
import { hashInviteToken, ipKey, newInviteToken } from "./operator-rules";
import { publicOrigin } from "./page-head";
import { guardianConsentErrors, type GuardianConsentInput } from "@/lib/payments/consent-rules";
import { mailSwitchNow, newMailStatus, sendSoon } from "@/lib/mail/outbox";
import { conferenceLines } from "@/lib/payments/conference-text";
import { paymentDueSubject, paymentDueText, registeredSubject, registeredText } from "@/lib/payments/confirmation-text";
import { paidRegistrationError, payLinkVisible, payUrl, paymentLinkError } from "@/lib/payments/payment-link-rules";
import {
  blankDetails,
  detailsErrors,
  detailsSchema,
  normalizeDetails,
  personRoleKey,
  personTitles,
  storedDietary,
  type RegistrationDetails,
} from "@/lib/payments/registration-details";
import {
  SYNC_FIELDS,
  changesTaskTitle,
  linkedTaskTitle,
  reviewRecord,
  syncPlan,
  withRoleReview,
  type SyncPlan,
} from "@/lib/payments/person-sync";
import { seatsLeft, ticketOnSale } from "@/lib/payments/pricing";
import { isActiveRegistration } from "@/lib/payments/registration-desk";
import {
  PURCHASER_LIMIT_MESSAGE,
  TOO_MANY_REGISTRATIONS,
  agreementsAccepted,
  countsAsFailure,
  duplicateAttendees,
  duplicateRegistrationMessage,
  holdDeadline,
  holdLapsed,
  holdUntilLabel,
  purchaserRefuses,
  successRefuses,
  matchAttendee,
  planRegistration,
  registrationCode,
  reviewChanges,
  shownTextMismatch,
  throttleRefuses,
  turnstileMode,
  type RegistrationCatalog,
} from "@/lib/payments/registration-rules";
import { latestGuardianText, writeOnlineConsent } from "./consent";
import { registrationInput } from "./registration-input";
import { chapterToday, readConferenceInfo } from "./registration-payment";

export { registrationInput };

type Sql = Awaited<ReturnType<typeof getSql>>;

const AGREEMENT_ORDER = ["privacy", "refund", "conduct"] as const;

type RegistrationEvent = {
  itemId: string;
  eventId: string;
  title: string;
  slug: string;
  whenLabel: string | null;
  location: string | null;
  kind: string | null;
  startsOn: string | null;
  published: boolean;
  startsAt: Date | string | null;
  timezone: string;
  chapterTimezone: string;
  enabled: boolean;
  intro: string | null;
  forSchools: string | null;
  manageMessage: string | null;
  housingNights: string | null;
  refundPolicy: string | null;
  contactLine: string | null;
  publicTitle: string | null;
  theme: string | null;
};

type PersonSnap = {
  id: string;
  display_name: string;
  given_name: string | null;
  family_name: string | null;
  dietary: string | null;
  religious_title: string | null;
  academic_title: string | null;
  city: string | null;
  state: string | null;
  phone: string | null;
  forgotten_at: Date | string | null;
};

type WebPerson = PersonSnap & { created: boolean; linkedByEmail: boolean };

function readEnv(name: string): string | undefined {
  if (typeof process === "undefined") return undefined;
  const value = process.env[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function iso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

function blankToNull(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  return text ? text : null;
}

function asNumber(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function asNumberOrNull(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function storedPaymentLink(value: string | null | undefined): string | null {
  const url = (value ?? "").trim();
  if (!url) return null;
  const env = typeof process === "undefined" ? undefined : process.env.VERCEL_ENV;
  if (paymentLinkError(url, env)) return null;
  return url;
}

function isUniqueViolation(err: unknown): boolean {
  if (err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "23505") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate key|unique constraint|unique index|23505/i.test(msg);
}

function clientIp(): string {
  try {
    const request = getRequest();
    const headers = request?.headers;
    if (!headers) return "unknown";
    const real = headers.get("x-real-ip")?.trim() ?? "";
    if (real) return real;
    const first = (headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() ?? "";
    return first || "unknown";
  } catch {
    return "unknown";
  }
}

function randomCodeBytes(): Uint8Array {
  if (typeof process === "undefined" || typeof process.getBuiltinModule !== "function") {
    throw new Error("Registration could not be completed. Please try again.");
  }
  return process.getBuiltinModule("node:crypto").randomBytes(4);
}

function eventYear(startsAt: Date | string | null, timeZone: string, now: Date): number {
  const parsed = startsAt == null ? now : startsAt instanceof Date ? startsAt : new Date(startsAt);
  const at = Number.isNaN(parsed.getTime()) ? now : parsed;
  try {
    const year = Number(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(at));
    if (Number.isFinite(year)) return year;
  } catch {
    // An unknown time zone falls through to the UTC year.
  }
  return at.getUTCFullYear();
}

function plusDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, (month || 1) - 1, day || 1));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function dueInSevenDays(timeZone: string, now = new Date()): string {
  let today: string;
  try {
    today = todayIn(timeZone, now);
  } catch {
    today = todayIn("UTC", now);
  }
  return plusDays(today, 7);
}

async function firstChapterId(sql: Sql): Promise<string | null> {
  const rows = await sql<{ id: string }>`select id from chapters order by created_at limit 1`;
  return rows[0]?.id ?? null;
}

export async function findRegistrationEvent(
  sql: Sql,
  chapterId: string,
  slug: string,
): Promise<RegistrationEvent | null> {
  const rows = await sql<{
    item_id: string;
    slug: string;
    when_label: string | null;
    location: string | null;
    kind: string | null;
    starts_on: string | null;
    published: boolean;
    event_id: string;
    title: string;
    starts_at: Date | string | null;
    timezone: string;
    chapter_timezone: string;
    use_book_registration: boolean;
    intro: string | null;
    for_schools: string | null;
    manage_message: string | null;
    housing_nights: string | null;
    refund_policy: string | null;
    contact_line: string | null;
    public_title: string | null;
    theme: string | null;
  }>`
    select i.id as item_id, i.slug, i.when_label, i.location, i.kind, i.starts_on, i.published, i.theme,
           e.id as event_id, e.title, e.starts_at, e.timezone, c.timezone as chapter_timezone,
           coalesce(rp.use_book_registration, false) as use_book_registration,
           rp.intro, rp.for_schools, rp.manage_message, rp.housing_nights, rp.refund_policy,
           c.contact_line, s.public_title
    from site_items i
    join events e on e.public_item_id = i.id and e.chapter_id = i.chapter_id
    join chapters c on c.id = e.chapter_id
    left join registration_pages rp on rp.event_id = e.id and rp.chapter_id = e.chapter_id
    left join site_settings s on s.chapter_id = e.chapter_id
    where i.chapter_id = ${chapterId} and i.slug = ${slug} and i.published
    order by e.created_at
    limit 1
  `;
  const row = rows[0];
  if (!row) return null;
  return {
    itemId: row.item_id,
    eventId: row.event_id,
    title: row.title,
    slug: row.slug,
    whenLabel: row.when_label,
    location: row.location,
    kind: row.kind,
    startsOn: row.starts_on,
    published: row.published,
    startsAt: row.starts_at,
    timezone: row.timezone,
    chapterTimezone: row.chapter_timezone,
    enabled: registrationOpen({
      flag: readEnv("BOOK_REGISTRATION"),
      spamMode: spamModeNow(),
      eventSwitch: row.use_book_registration === true,
    }),
    intro: row.intro,
    forSchools: row.for_schools,
    manageMessage: row.manage_message,
    housingNights: row.housing_nights,
    refundPolicy: row.refund_policy,
    contactLine: row.contact_line,
    publicTitle: row.public_title,
    theme: row.theme,
  };
}

async function loadCatalog(sql: Sql, chapterId: string, eventId: string, now: Date): Promise<RegistrationCatalog & {
  pageTickets: {
    id: string;
    kind: string;
    name: string;
    description: string | null;
    price_cents: number;
    for_minors: boolean;
    needs_code: boolean;
    partIds: string[];
    onSale: boolean;
    full: boolean;
    hasPaymentLink: boolean;
    affiliation_prompt: string | null;
  }[];
  pageParts: { id: string; title: string; left: number | null }[];
}> {
  const tickets = await sql<{
    id: string;
    kind: string;
    name: string;
    description: string | null;
    price_cents: number | string;
    for_minors: boolean;
    needs_code: boolean;
    sales_start: Date | string | null;
    sales_end: Date | string | null;
    active: boolean;
    payment_link: string | null;
    affiliation_prompt: string | null;
    person_role: string | null;
  }>`
    select id, kind, name, description, price_cents, for_minors, needs_code, sales_start, sales_end, active,
           payment_link, affiliation_prompt, person_role
    from ticket_types
    where event_id = ${eventId} and chapter_id = ${chapterId}
    order by sort_order, name
  `;
  const parts = await sql<{
    id: string;
    title: string;
    capacity: number | string | null;
    held: number | string;
    taken: number | string;
  }>`
    select id, title, capacity, held, taken
    from event_parts
    where event_id = ${eventId} and chapter_id = ${chapterId}
    order by sort_order, title
  `;
  const links = await sql<{ ticket_type_id: string; part_id: string }>`
    select l.ticket_type_id, l.part_id
    from ticket_type_parts l
    join event_parts p on p.id = l.part_id
    where p.event_id = ${eventId} and p.chapter_id = ${chapterId}
  `;
  const partIdsOf = (ticketId: string) =>
    links.filter((link) => link.ticket_type_id === ticketId).map((link) => link.part_id);
  const catalogParts = parts.map((part) => ({
    id: part.id,
    title: part.title,
    capacity: asNumberOrNull(part.capacity),
    held: asNumber(part.held),
    taken: asNumber(part.taken),
  }));
  const catalogTickets = tickets
    .filter((ticket) => ticket.kind === "admission" || ticket.kind === "add_on")
    .map((ticket) => ({
      id: ticket.id,
      kind: ticket.kind,
      name: ticket.name,
      price_cents: asNumber(ticket.price_cents),
      for_minors: ticket.for_minors,
      needs_code: ticket.needs_code,
      active: ticket.active,
      sales_start: iso(ticket.sales_start),
      sales_end: iso(ticket.sales_end),
      partIds: partIdsOf(ticket.id),
      payment_link: storedPaymentLink(ticket.payment_link),
      affiliation_prompt: blankToNull(ticket.affiliation_prompt),
      person_role: personRoleKey(ticket.person_role),
    }));
  const leftOf = new Map(catalogParts.map((part) => [part.id, seatsLeft(part)]));
  const pageTickets = catalogTickets
    .filter((ticket) => ticket.active)
    .map((ticket) => ({
      id: ticket.id,
      kind: ticket.kind,
      name: ticket.name,
      description: tickets.find((row) => row.id === ticket.id)?.description ?? null,
      price_cents: ticket.price_cents,
      for_minors: ticket.for_minors,
      needs_code: ticket.needs_code,
      partIds: ticket.partIds,
      onSale: ticketOnSale(ticket, now),
      full: ticket.partIds.some((partId) => leftOf.get(partId) === 0),
      hasPaymentLink: Boolean(ticket.payment_link),
      affiliation_prompt: ticket.affiliation_prompt ?? null,
    }));
  return {
    tickets: catalogTickets,
    parts: catalogParts,
    pageTickets,
    pageParts: catalogParts.map((part) => ({ id: part.id, title: part.title, left: leftOf.get(part.id) ?? null })),
  };
}

async function latestAgreements(sql: Sql, chapterId: string, eventId: string) {
  const rows = await sql<{ id: string; kind: string; html: string }>`
    select distinct on (kind) id, kind, html
    from consent_texts
    where event_id = ${eventId} and chapter_id = ${chapterId}
      and kind in ('privacy', 'refund', 'conduct')
    order by kind, created_at desc, id desc
  `;
  return [...rows].sort(
    (a, b) => AGREEMENT_ORDER.indexOf(a.kind as (typeof AGREEMENT_ORDER)[number]) - AGREEMENT_ORDER.indexOf(b.kind as (typeof AGREEMENT_ORDER)[number]),
  );
}

/** The guardian text that opens this event to minors. A text that was cleared counts as none. */
async function openGuardianText(sql: Sql, chapterId: string, eventId: string) {
  const text = await latestGuardianText(sql, chapterId, eventId);
  return text?.html.trim() ? text : null;
}

function registerPayload(
  event: RegistrationEvent,
  catalog: Awaited<ReturnType<typeof loadCatalog>>,
  agreements: { id: string; kind: string; html: string }[],
  guardian: { id: string; html: string } | null,
) {
  return {
    enabled: event.enabled,
    event: {
      title: event.title,
      slug: event.slug,
      when_label: event.whenLabel,
      location: event.location,
      theme: event.theme,
    },
    intro: event.intro,
    for_schools: event.forSchools,
    refund_policy: event.refundPolicy,
    tickets: catalog.pageTickets,
    parts: catalog.pageParts,
    agreements,
    guardianConsent: guardian ? { id: guardian.id, html: guardian.html } : null,
    turnstileSiteKey: readEnv("TURNSTILE_SITE_KEY") ?? null,
    public_title: event.publicTitle,
  };
}

function consentInput(person: {
  guardianName?: string;
  guardianPhone?: string;
  guardianEmail?: string;
  relationship?: string;
  emergencyName?: string;
  emergencyPhone?: string;
  medicalNotes?: string;
  photoRelease?: boolean;
  agreed?: boolean;
  signature?: string;
}): GuardianConsentInput {
  return {
    guardianName: person.guardianName ?? "",
    guardianPhone: person.guardianPhone ?? "",
    guardianEmail: person.guardianEmail,
    relationship: person.relationship ?? "",
    emergencyName: person.emergencyName ?? "",
    emergencyPhone: person.emergencyPhone ?? "",
    medicalNotes: person.medicalNotes,
    photoRelease: person.photoRelease === true,
    agreed: person.agreed === true,
    signature: person.signature ?? "",
  };
}

async function takeSeats(
  sql: Sql,
  chapterId: string,
  partNeeds: Record<string, number>,
  titles: Map<string, string>,
) {
  for (const [partId, n] of Object.entries(partNeeds)) {
    if (n <= 0) continue;
    const rows = await sql<{ id: string }>`
      update event_parts set taken = taken + ${n}
      where id = ${partId} and chapter_id = ${chapterId}
        and (capacity is null or taken + held + ${n} <= capacity)
      returning id
    `;
    if (!rows[0]) throw new Error(`${titles.get(partId) ?? "That part"} is full.`);
  }
}

async function verifyTurnstile(token: string | undefined, ip: string, secret: string) {
  const body = new URLSearchParams({ secret, response: token ?? "", remoteip: ip });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: controller.signal,
    });
    const payload = (await response.json()) as { success?: boolean };
    if (payload.success !== true) throw new Error("Please complete the check and try again.");
  } catch (err) {
    if (err instanceof Error && err.message === "Please complete the check and try again.") throw err;
    throw new Error("Please complete the check and try again.");
  } finally {
    clearTimeout(timer);
  }
}

function profileForNewPerson(
  details: RegistrationDetails | undefined,
  dietaryText: string | null | undefined,
  roleKey: string | null | undefined,
) {
  const titles = personTitles(details?.title ?? "");
  return {
    religiousTitle: titles.religiousTitle,
    academicTitle: titles.academicTitle,
    city: blankToNull(details?.city),
    state: blankToNull(details?.state),
    dietary: storedDietary(details?.dietaryTags ?? [], dietaryText),
    roleKey: personRoleKey(roleKey),
  };
}

async function createWebPerson(
  sql: Sql,
  chapterId: string,
  input: {
    givenName: string;
    familyName: string | null;
    email: string | null;
    phone: string | null;
    newsConsent: "yes" | "no";
    profile?: {
      religiousTitle: string | null;
      academicTitle: string | null;
      city: string | null;
      state: string | null;
      dietary: string | null;
      roleKey: string | null;
    };
  },
): Promise<WebPerson> {
  const givenName = input.givenName.trim();
  const familyName = (input.familyName ?? "").trim();
  const displayName = composePersonName({ givenName, familyName });
  const id = nid();
  const profile = input.profile;
  const roleKey = profile?.roleKey || "friend";
  try {
    await withSavepoint(sql, async () => {
      await sql`
        insert into persons (
          id, chapter_id, display_name, given_name, family_name, email, phone,
          source, country, news_consent, news_consent_at,
          religious_title, academic_title, city, state, dietary
        ) values (
          ${id}, ${chapterId}, ${displayName}, ${givenName || null}, ${familyName || null}, ${input.email}, ${input.phone},
          ${"web"}, ${"United States"}, ${input.newsConsent},
          case when ${input.newsConsent} = 'yes' then now() else null end,
          ${profile?.religiousTitle ?? null}, ${profile?.academicTitle ?? null},
          ${profile?.city ?? null}, ${profile?.state ?? null}, ${profile?.dietary ?? null}
        )
      `;
    });
    await sql`insert into person_roles (person_id, role_key) values (${id}, ${roleKey})`;
    return {
      id,
      display_name: displayName,
      given_name: givenName || null,
      family_name: familyName || null,
      dietary: profile?.dietary ?? null,
      religious_title: profile?.religiousTitle ?? null,
      academic_title: profile?.academicTitle ?? null,
      city: profile?.city ?? null,
      state: profile?.state ?? null,
      phone: input.phone,
      forgotten_at: null,
      created: true,
      linkedByEmail: false,
    };
  } catch (err) {
    if (!isUniqueViolation(err) || input.email) throw err;
    const existing = await sql<PersonSnap>`
      select id, display_name, given_name, family_name, dietary,
        religious_title, academic_title, city, state, phone, forgotten_at
      from persons
      where chapter_id = ${chapterId} and email is null and lower(display_name) = ${displayName.toLowerCase()}
      limit 1
    `;
    const row = existing[0];
    if (!row) throw err;
    return { ...row, created: false, linkedByEmail: false };
  }
}

async function personByEmail(sql: Sql, chapterId: string, email: string): Promise<PersonSnap | null> {
  const found = await findPersonByEmail(sql, chapterId, email);
  if (!found) return null;
  const rows = await sql<PersonSnap>`
    select id, display_name, given_name, family_name, dietary,
      religious_title, academic_title, city, state, phone, forgotten_at
    from persons
    where id = ${found.id} and chapter_id = ${chapterId}
    limit 1
  `;
  return rows[0] ?? null;
}

async function fillBlankFields(
  sql: Sql,
  chapterId: string,
  personId: string,
  fill: SyncPlan["fill"],
  code: string,
) {
  const fields = SYNC_FIELDS.filter((field) => Boolean(fill[field]));
  if (fields.length === 0) return;
  const saved = await sql<{ id: string }>`
    update persons set
      religious_title = coalesce(${fill.religious_title ?? null}, religious_title),
      academic_title = coalesce(${fill.academic_title ?? null}, academic_title),
      city = coalesce(${fill.city ?? null}, city),
      state = coalesce(${fill.state ?? null}, state),
      phone = coalesce(${fill.phone ?? null}, phone),
      dietary = coalesce(${fill.dietary ?? null}, dietary)
    where id = ${personId} and chapter_id = ${chapterId} and forgotten_at is null
    returning id
  `;
  if (!saved[0]) return;
  await recordAudit(sql, {
    chapterId,
    actor: "public",
    action: "person_filled_from_registration",
    entity: "person",
    entityId: personId,
    detail: { code, fields },
  });
}

/** Fill blanks and collect conflicts for a person matched by email. New people are not passed here. */
async function syncEmailMatch(
  sql: Sql,
  chapterId: string,
  person: PersonSnap,
  typed: {
    title?: string | null;
    city?: string | null;
    state?: string | null;
    phone?: string | null;
    dietaryTags?: readonly string[];
    dietaryText?: string | null;
    givenName: string;
    familyName: string;
    roleKey: string | null;
    code: string;
  },
): Promise<ReturnType<typeof withRoleReview>> {
  if (person.forgotten_at) return null;
  const plan = syncPlan(person, {
    title: typed.title,
    city: typed.city,
    state: typed.state,
    phone: typed.phone,
    dietaryTags: typed.dietaryTags,
    dietaryText: typed.dietaryText,
  });
  await fillBlankFields(sql, chapterId, person.id, plan.fill, typed.code);
  const names = reviewChanges(
    { given_name: person.given_name, family_name: person.family_name, dietary: person.dietary },
    { givenName: typed.givenName, familyName: typed.familyName, dietary: typed.dietaryText },
  );
  return withRoleReview(reviewRecord(names, plan.differ), typed.roleKey);
}

async function addTask(
  sql: Sql,
  chapterId: string,
  title: string,
  dueOn: string,
  eventId: string,
  personId: string,
) {
  const id = nid();
  await sql`
    insert into tasks (id, chapter_id, title, due_on, status, event_id, person_id, hat)
    values (${id}, ${chapterId}, ${title}, ${dueOn}, ${"open"}, ${eventId}, ${personId}, ${"secretary"})
  `;
}

/** Public register page. Null until an editor turns registration on. */
export const getRegisterPage = createServerFn({ method: "GET" })
  .validator((slug: string) => z.string().min(1).max(200).parse(slug))
  .handler(async ({ data: slug }) => {
    const sql = await getSql();
    const chapterId = await firstChapterId(sql);
    if (!chapterId) return null;
    const event = await findRegistrationEvent(sql, chapterId, slug);
    if (!event?.enabled) return null;
    const now = new Date();
    const [catalog, agreements, guardian] = await Promise.all([
      loadCatalog(sql, chapterId, event.eventId, now),
      latestAgreements(sql, chapterId, event.eventId),
      openGuardianText(sql, chapterId, event.eventId),
    ]);
    return registerPayload(event, catalog, agreements, guardian);
  });

/** Same page for an editor or a viewer, including while the switch is off. */
export const getRegisterPreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((slug: string) => z.string().min(1).max(200).parse(slug))
  .handler(async ({ context, data: slug }) => {
    const member = await loadMember(context.userId);
    const sql = await getSql();
    const event = await findRegistrationEvent(sql, member.chapterId, slug);
    if (!event) return null;
    const now = new Date();
    const [catalog, agreements, guardian] = await Promise.all([
      loadCatalog(sql, member.chapterId, event.eventId, now),
      latestAgreements(sql, member.chapterId, event.eventId),
      openGuardianText(sql, member.chapterId, event.eventId),
    ]);
    return registerPayload(event, catalog, agreements, guardian);
  });

function keepRegistrationError(message: string): boolean {
  return (
    message === "The same person is listed twice." ||
    message === "Two people have the same email. Leave the email blank for the second person." ||
    message === duplicateRegistrationMessage() ||
    message === TOO_MANY_REGISTRATIONS ||
    message === PURCHASER_LIMIT_MESSAGE ||
    message.endsWith(" is full.")
  );
}

export const createRegistration = createServerFn({ method: "POST" })
  .validator(registrationInput.parse)
  .handler(async ({ data }) => {
    const sql = await getSql();
    const ip = clientIp();
    // A raw IP is never stored. The throttle key is a keyed hash.
    const throttleKey = `register:${ipKey(ip)}`;
    if (throttleRefuses(await throttleCount(sql, throttleKey))) {
      throw new Error("Too many attempts. Please try again in an hour.");
    }
    if (successRefuses(await throttleCount(sql, `register-ok:${ipKey(ip)}`))) {
      throw new Error(TOO_MANY_REGISTRATIONS);
    }
    try {
    if ((data.website ?? "").trim()) throw new Error("Please try again.");

    const mode = turnstileMode(
      {
        siteKey: readEnv("TURNSTILE_SITE_KEY"),
        secretKey: readEnv("TURNSTILE_SECRET_KEY"),
      },
      readEnv("VERCEL_ENV"),
    );
    if (mode === "misconfigured") throw new Error("Registration is not available right now.");
    if (mode === "verify") await verifyTurnstile(data.turnstileToken, ip, readEnv("TURNSTILE_SECRET_KEY") ?? "");

    const chapterId = await firstChapterId(sql);
    const event = chapterId ? await findRegistrationEvent(sql, chapterId, data.slug.trim()) : null;
    if (!chapterId || !event?.enabled) throw new Error("Registration is not open.");

    const now = new Date();
    const [catalog, agreements, guardianText] = await Promise.all([
      loadCatalog(sql, chapterId, event.eventId, now),
      latestAgreements(sql, chapterId, event.eventId),
      openGuardianText(sql, chapterId, event.eventId),
    ]);
    const staleText = shownTextMismatch({
      currentAgreementIds: agreements.map((row) => row.id),
      currentConsentId: guardianText?.id ?? null,
      sentAgreementIds: data.acceptedAgreementIds,
      sentConsentId: data.consentTextId,
      consentRequired: Boolean(guardianText) && data.attendees.some((person) => person.under18),
    });
    if (staleText) throw new Error(staleText);
    if (!agreementsAccepted(agreements.map((row) => row.id), data.acceptedAgreementIds)) {
      throw new Error("The terms changed while you were registering. Please review them and agree again.");
    }
    if (!data.purchaser.name.trim()) throw new Error("Enter the purchaser's name.");
    const plan = planRegistration(
      {
        attendees: data.attendees.map((person) => ({
          givenName: person.givenName,
          familyName: person.familyName,
          email: person.email,
          under18: person.under18,
          adultConfirmed: person.adultConfirmed,
          admissionId: person.admissionId,
          addOnIds: person.addOnIds,
        })),
      },
      catalog,
      now,
      { guardianConsent: Boolean(guardianText) },
    );
    if (!plan.ok) throw new Error(plan.error);
    const paidError = paidRegistrationError({
      totalCents: plan.totalCents,
      attendeeCount: data.attendees.length,
      lines: plan.lines.map((line) => {
        const ticket = catalog.tickets.find((item) => item.id === line.ticketId);
        return { priceCents: line.priceCents, kind: ticket?.kind ?? "", paymentLink: ticket?.payment_link ?? null };
      }),
    });
    if (paidError) throw new Error(paidError);
    const registrationStatus = plan.totalCents > 0 ? "pending" : "free";
    const refundPolicyShown = Boolean((event.refundPolicy ?? "").trim());
    const prepared = data.attendees.map((person) => {
      const admission = catalog.tickets.find((ticket) => ticket.id === person.admissionId);
      const parsed = detailsSchema(event.housingNights).safeParse(
        normalizeDetails(person.details ?? blankDetails()),
      );
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message || "Check the form and try again.");
      const message = detailsErrors(parsed.data, {
        refundPolicyShown,
        paid: (admission?.price_cents ?? 0) > 0,
        affiliationPrompt: admission?.affiliation_prompt,
        affiliation: person.badgeAffiliation,
      })[0];
      if (message) throw new Error(message);
      return { details: parsed.data, roleKey: personRoleKey(admission?.person_role) };
    });
    for (const person of data.attendees) {
      if (!person.under18 || person.consent === "later") continue;
      if (!guardianText) throw new Error("Registration for students under 18 is not open yet.");
      const message = guardianConsentErrors(consentInput(person))[0];
      if (message) throw new Error(message);
    }
    // Same keyed hash the throttle stores. The address itself is not saved on the consent.
    const signedIp = ipKey(ip);

    const titles = new Map(catalog.parts.map((part) => [part.id, part.title]));
    const conference = registrationStatus === "free" ? await readConferenceInfo(chapterId, event.eventId) : null;
    try {
      const confirmationId = nid();
      const created = await withTransaction(async (tx) => {
        const locked = await tx<{ id: string }>`
          select id from events where id = ${event.eventId} and chapter_id = ${chapterId} for update
        `;
        if (!locked[0]) throw new Error("Registration could not be completed. Please try again.");

        const repeated = duplicateAttendees(data.attendees);
        if (repeated) throw new Error(repeated);

        const purchaserEmail = lowerEmail(data.purchaser.email);
        if (!purchaserEmail) throw new Error("Registration could not be completed. Please try again.");
        const emails: string[] = [];
        for (const person of data.attendees) {
          const email = lowerEmail(person.email);
          if (email && !emails.includes(email)) emails.push(email);
        }
        const conflicts = emails.length
          ? await tx<{
              email: string;
              status: string;
              created_at: Date | string;
              hold_hours: number | string | null;
            }>`
              select lower(a.email) as email, r.status, r.created_at, rp.hold_hours
              from registration_attendees a
              join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
              left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
              where a.chapter_id = ${chapterId}
                and r.event_id = ${event.eventId}
                and r.status in ('free', 'paid', 'pending')
                and a.cancelled_at is null
                and a.email is not null
                and lower(a.email) = any(${emails}::text[])
            `
          : [];
        const found = new Set(
          conflicts
            .filter((row) => {
              if (row.status !== "pending") return true;
              const hours = row.hold_hours == null || row.hold_hours === "" ? null : Number(row.hold_hours);
              return !holdLapsed(row.created_at, now, hours);
            })
            .map((row) => (row.email ?? "").toLowerCase()),
        );
        const hit = emails.find((email) => found.has(email));
        if (hit) throw new Error(duplicateRegistrationMessage());

        const purchaserRows = await tx<{ count: number | string }>`
          select count(*)::int as count
          from registrations
          where chapter_id = ${chapterId}
            and event_id = ${event.eventId}
            and lower(purchaser_email) = ${purchaserEmail}
            and status in ('pending', 'paid', 'free')
        `;
        if (purchaserRefuses(asNumber(purchaserRows[0]?.count))) throw new Error(PURCHASER_LIMIT_MESSAGE);

        await takeSeats(tx, chapterId, plan.partNeeds, titles);

        const purchaserName = data.purchaser.name.trim();
        let purchaser = await personByEmail(tx, chapterId, purchaserEmail);
        if (!purchaser) {
          const split = splitWalkupName(purchaserName);
          const sameEmail = data.attendees.findIndex((person) => lowerEmail(person.email) === purchaserEmail);
          const profile =
            sameEmail >= 0
              ? profileForNewPerson(
                  prepared[sameEmail]?.details,
                  data.attendees[sameEmail]?.dietary,
                  prepared[sameEmail]?.roleKey,
                )
              : undefined;
          try {
            purchaser = await createWebPerson(tx, chapterId, {
              givenName: split.givenName,
              familyName: split.familyName,
              email: purchaserEmail,
              phone: blankToNull(data.purchaser.phone),
              newsConsent: data.newsOptIn ? "yes" : "no",
              ...(profile ? { profile } : {}),
            });
          } catch (err) {
            if (!isUniqueViolation(err)) throw err;
            purchaser = await personByEmail(tx, chapterId, purchaserEmail);
            if (!purchaser) throw err;
          }
        }
        const freshPeople = new Set<string>();
        if ("created" in purchaser && purchaser.created) freshPeople.add(purchaser.id);

        const registrationId = nid();
        const token = newInviteToken();
        const tokenHash = hashInviteToken(token);
        const year = eventYear(event.startsAt, event.timezone || event.chapterTimezone, now);
        let code = "";
        let inserted = false;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          code = registrationCode(year, randomCodeBytes());
          try {
            await withSavepoint(tx, async () => {
              await tx`
                insert into registrations (
                  id, chapter_id, event_id, code, status,
                  purchaser_name, purchaser_email, purchaser_phone, purchaser_person_id,
                  total_cents, news_opt_in, heard_from, utm_source, manage_token_hash
                ) values (
                  ${registrationId}, ${chapterId}, ${event.eventId}, ${code}, ${registrationStatus},
                  ${purchaserName}, ${purchaserEmail}, ${blankToNull(data.purchaser.phone)}, ${purchaser.id},
                  ${plan.totalCents}, ${data.newsOptIn}, ${blankToNull(data.heardFrom)}, ${blankToNull(data.utmSource)}, ${tokenHash}
                )
              `;
            });
            inserted = true;
            break;
          } catch (err) {
            if (!isUniqueViolation(err) || attempt === 4) throw err;
          }
        }
        if (!inserted) throw new Error("Registration could not be completed. Please try again.");

        const dueOn = dueInSevenDays(event.chapterTimezone || event.timezone, now);
        let purchaserSynced = freshPeople.has(purchaser.id);
        const attendeeNames: string[] = [];
        for (let index = 0; index < data.attendees.length; index += 1) {
          const typed = data.attendees[index];
          const given = typed.givenName.trim();
          const family = typed.familyName.trim();
          const email = lowerEmail(typed.email);
          const byEmail = email ? await personByEmail(tx, chapterId, email) : null;
          const sameName = await tx<{ id: string; email: string | null }>`
            select id, email from persons
            where chapter_id = ${chapterId}
              and lower(coalesce(given_name, '')) = ${given.toLowerCase()}
              and lower(coalesce(family_name, '')) = ${family.toLowerCase()}
            order by id
          `;
          const matched = matchAttendee({ email, givenName: given, familyName: family }, byEmail, sameName);
          let person: WebPerson | PersonSnap;
          let review: ReturnType<typeof withRoleReview> = null;
          if (matched.action === "link" && byEmail) {
            person = byEmail;
            if (!freshPeople.has(byEmail.id)) {
              if (byEmail.id === purchaser.id) purchaserSynced = true;
              const details = prepared[index]?.details;
              review = await syncEmailMatch(tx, chapterId, byEmail, {
                title: details?.title,
                city: details?.city,
                state: details?.state,
                phone: byEmail.id === purchaser.id ? data.purchaser.phone : null,
                dietaryTags: details?.dietaryTags,
                dietaryText: typed.dietary,
                givenName: given,
                familyName: family,
                roleKey: prepared[index]?.roleKey ?? null,
                code,
              });
              if (review) {
                await addTask(tx, chapterId, changesTaskTitle(byEmail.display_name), dueOn, event.eventId, byEmail.id);
              } else {
                await addTask(tx, chapterId, linkedTaskTitle(byEmail.display_name), dueOn, event.eventId, byEmail.id);
              }
            }
          } else {
            let created: WebPerson;
            try {
              created = await createWebPerson(tx, chapterId, {
                givenName: given,
                familyName: family,
                email,
                phone: null,
                newsConsent: "no",
                profile: profileForNewPerson(prepared[index]?.details, typed.dietary, prepared[index]?.roleKey),
              });
            } catch (err) {
              if (!isUniqueViolation(err) || !email) throw err;
              const again = await personByEmail(tx, chapterId, email);
              if (!again) throw err;
              created = { ...again, created: false, linkedByEmail: true };
            }
            person = created;
            if (created.created) freshPeople.add(created.id);
            if (!created.created && created.linkedByEmail) {
              if (created.id === purchaser.id) purchaserSynced = true;
              const details = prepared[index]?.details;
              review = await syncEmailMatch(tx, chapterId, created, {
                title: details?.title,
                city: details?.city,
                state: details?.state,
                phone: created.id === purchaser.id ? data.purchaser.phone : null,
                dietaryTags: details?.dietaryTags,
                dietaryText: typed.dietary,
                givenName: given,
                familyName: family,
                roleKey: prepared[index]?.roleKey ?? null,
                code,
              });
              if (review) {
                await addTask(tx, chapterId, changesTaskTitle(created.display_name), dueOn, event.eventId, created.id);
              }
            } else if (!created.created) {
              review = withRoleReview(
                reviewChanges(
                  { given_name: created.given_name, family_name: created.family_name, dietary: created.dietary },
                  { givenName: given, familyName: family, dietary: typed.dietary },
                ),
                prepared[index]?.roleKey,
              );
              await addTask(
                tx,
                chapterId,
                `Web registration: check ${created.display_name} (matched by name only)`,
                dueOn,
                event.eventId,
                created.id,
              );
            } else if (matched.action === "create" && matched.possibleDuplicateOf) {
              await addTask(
                tx,
                chapterId,
                `Web registration: possible duplicate of ${created.display_name}`,
                dueOn,
                event.eventId,
                created.id,
              );
            }
          }

          const attendeeId = nid();
          const reviewJson = review ? JSON.stringify(review) : null;
          const detailsJson = JSON.stringify(prepared[index]?.details ?? blankDetails());
          await tx`
            insert into registration_attendees (
              id, chapter_id, registration_id, given_name, family_name, email,
              badge_affiliation, dietary, accessibility, person_id, review_changes, is_minor,
              details, emergency_name, emergency_phone
            ) values (
              ${attendeeId}, ${chapterId}, ${registrationId}, ${given}, ${family}, ${email},
              ${blankToNull(typed.badgeAffiliation)}, ${blankToNull(typed.dietary)}, ${blankToNull(typed.accessibility)},
              ${person.id}, ${reviewJson}::jsonb, ${typed.under18},
              ${detailsJson}::jsonb,
              ${typed.under18 ? null : blankToNull(typed.emergencyName)},
              ${typed.under18 ? null : blankToNull(typed.emergencyPhone)}
            )
          `;
          if (typed.under18 && typed.consent !== "later") {
            if (!guardianText) throw new Error("Registration for students under 18 is not open yet.");
            await writeOnlineConsent(tx, {
              chapterId,
              attendeeId,
              studentPersonId: person.id,
              textId: guardianText.id,
              signedIp,
              consent: consentInput(typed),
              inTransaction: true,
            });
          }
          for (const line of plan.lines.filter((item) => item.attendeeIndex === index)) {
            await tx`
              insert into attendee_items (attendee_id, ticket_type_id, price_cents)
              values (${attendeeId}, ${line.ticketId}, ${line.priceCents})
            `;
          }
          const participationId = await placeParticipation(tx, {
            chapterId,
            eventId: event.eventId,
            personId: person.id,
            attendeeId,
            dietary: blankToNull(typed.dietary),
          });
          await tx`
            update registration_attendees set participation_id = ${participationId}
            where id = ${attendeeId} and chapter_id = ${chapterId}
          `;
          attendeeNames.push(`${given} ${family}`.trim());
        }

        if (!purchaserSynced) {
          const phonePlan = syncPlan(purchaser, { phone: data.purchaser.phone });
          await fillBlankFields(tx, chapterId, purchaser.id, phonePlan.fill, code);
          await addTask(tx, chapterId, linkedTaskTitle(purchaser.display_name), dueOn, event.eventId, purchaser.id);
        }

        const origin = publicOrigin({
          PUBLIC_ORIGIN: readEnv("PUBLIC_ORIGIN"),
          BETTER_AUTH_URL: readEnv("BETTER_AUTH_URL"),
        });
        const pageUrl = origin ? `${origin}/r/${token}` : `/r/${token}`;
        const pricedAdmission = catalog.tickets.find(
          (ticket) =>
            ticket.kind === "admission" &&
            plan.lines.some((line) => line.ticketId === ticket.id && line.priceCents > 0),
        );
        const link = registrationStatus === "pending" ? (pricedAdmission?.payment_link ?? "").trim() : "";
        const payLink = link ? payUrl(link, code, purchaserEmail) : "";
        const hourRows = await tx<{ hold_hours: number | string | null }>`
          select hold_hours from registration_pages
          where event_id = ${event.eventId} and chapter_id = ${chapterId}
        `;
        const rawHours = hourRows[0]?.hold_hours;
        const holdHours = rawHours == null || rawHours === "" ? null : Number(rawHours);
        const createdRows = await tx<{ created_at: Date | string }>`
          select created_at from registrations
          where id = ${registrationId} and chapter_id = ${chapterId}
        `;
        const eventZone = (event.timezone ?? "").trim() || (event.chapterTimezone ?? "").trim();
        const chapterZone = (event.chapterTimezone ?? "").trim() || eventZone;
        const whenText = eventWhenText({
          whenLabel: event.whenLabel,
          startsOn: event.startsOn,
          startsAt: event.startsAt,
          timeZone: eventZone,
        });
        const deadline =
          registrationStatus === "pending" ? holdDeadline(createdRows[0]?.created_at ?? null, holdHours) : null;
        let holdLabel: string | null = null;
        if (deadline) {
          try {
            holdLabel = holdUntilLabel(deadline, chapterZone);
          } catch {
            holdLabel = null;
          }
        }
        let mail: { subject: string; text: string };
        if (registrationStatus === "free") {
          const names = await tx<{ name: string | null }>`
            select coalesce(nullif(btrim(s.public_title), ''), c.name) as name
            from chapters c left join site_settings s on s.chapter_id = c.id
            where c.id = ${chapterId}
          `;
          const ticketNames = new Map(catalog.tickets.map((ticket) => [ticket.id, ticket.name]));
          mail = {
            subject: registeredSubject(event.title),
            text: registeredText({
              purchaserName,
              amountCents: 0,
              method: null,
              checkNumber: null,
              paymentId: null,
              paidOn: whenLabelFor(chapterToday(event.chapterTimezone)) ?? "",
              chapterName: names[0]?.name ?? null,
              eventTitle: event.title,
              code,
              attendees: attendeeNames.map((name, index) => ({
                name,
                tickets: plan.lines
                  .filter((line) => line.attendeeIndex === index)
                  .map((line) => ticketNames.get(line.ticketId) ?? "")
                  .filter(Boolean),
              })),
              whenLabel: whenText,
              location: event.location,
              contactLine: event.contactLine,
              pageUrl,
              conference: conference ? conferenceLines(conference) : [],
            }),
          };
        } else {
          mail = {
            subject: paymentDueSubject(event.title),
            text: paymentDueText({
              purchaserName,
              eventTitle: event.title,
              code,
              names: attendeeNames,
              whenLabel: whenText,
              location: event.location,
              pageUrl,
              contactLine: event.contactLine,
              totalCents: plan.totalCents,
              payUrl: payLink || null,
              holdUntil: holdLabel,
            }),
          };
        }
        await tx`
          insert into mail_outbox (
            id, chapter_id, stream, template_key, to_address, to_name, person_id, registration_id,
            subject, text_body, status
          ) values (
            ${confirmationId}, ${chapterId}, ${"transactional"}, ${"registration_confirmation"},
            ${purchaserEmail}, ${purchaserName}, ${purchaser.id}, ${registrationId},
            ${mail.subject}, ${mail.text},
            ${newMailStatus()}
          )
        `;
        await recordAudit(tx, {
          chapterId,
          actor: "public",
          action: "registration_created",
          entity: "registration",
          entityId: registrationId,
          detail: {
            code,
            attendees: data.attendees.length,
            agreements: data.acceptedAgreementIds,
            eventId: event.eventId,
          },
        });
        return {
          manageUrl: `/r/${token}`,
          code,
          status: registrationStatus,
          totalCents: plan.totalCents,
          ...(payLink ? { payUrl: payLink } : {}),
          ...(holdLabel ? { holdUntilLabel: holdLabel } : {}),
          ...(whenText ? { whenLabel: whenText } : {}),
        };
      });
      await recordThrottleHit(sql, `register-ok:${ipKey(ip)}`);
      await sendSoon(confirmationId);
      return { ...created, ...(mailSwitchNow().on ? { emailing: true as const } : {}) };
    } catch (err) {
      if (err instanceof Error && keepRegistrationError(err.message)) throw err;
      throw new Error("Registration could not be completed. Please try again.");
    }
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (countsAsFailure(message)) await recordThrottleFailure(sql, throttleKey);
      throw err;
    }
  });

async function placeParticipation(
  sql: Sql,
  input: {
    chapterId: string;
    eventId: string;
    personId: string;
    attendeeId: string;
    dietary: string | null;
  },
): Promise<string> {
  const existing = await sql<{ id: string; guest_status: string | null }>`
    select id, guest_status
    from participations
    where chapter_id = ${input.chapterId} and event_id = ${input.eventId}
      and person_id = ${input.personId} and party_type = 'person'
    limit 1
  `;
  const updateRow = async (row: { id: string; guest_status: string | null }) => {
    await sql`
      update registration_attendees set
        prior_guest_status = ${row.guest_status},
        created_participation = false
      where id = ${input.attendeeId} and chapter_id = ${input.chapterId}
    `;
    await sql`
      update participations set
        guest_status = 'attending',
        registration_attendee_id = ${input.attendeeId}
      where id = ${row.id} and chapter_id = ${input.chapterId}
    `;
    return row.id;
  };
  if (existing[0]) return updateRow(existing[0]);
  const id = nid();
  try {
    await withSavepoint(sql, async () => {
      await sql`
        insert into participations (
          id, chapter_id, event_id, party_type, person_id, kind_key, guest_status, source,
          party_size, dietary_for_this_event, registration_attendee_id
        ) values (
          ${id}, ${input.chapterId}, ${input.eventId}, ${"person"}, ${input.personId}, ${"guest"},
          ${"attending"}, ${"web"}, ${1}, ${input.dietary}, ${input.attendeeId}
        )
      `;
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const again = await sql<{ id: string; guest_status: string | null }>`
      select id, guest_status
      from participations
      where chapter_id = ${input.chapterId} and event_id = ${input.eventId}
        and person_id = ${input.personId} and party_type = 'person'
      limit 1
    `;
    if (!again[0]) throw err;
    return updateRow(again[0]);
  }
  await sql`
    update registration_attendees set created_participation = true
    where id = ${input.attendeeId} and chapter_id = ${input.chapterId}
  `;
  return id;
}

export const getManagePage = createServerFn({ method: "GET" })
  .validator((token: string) => z.string().min(1).max(200).parse(token))
  .handler(async ({ data: token }) => {
    const sql = await getSql();
    const chapterId = await firstChapterId(sql);
    if (!chapterId) return null;
    const rows = await sql<{
      id: string;
      code: string;
      status: string;
      total_cents: number | string;
      purchaser_email: string;
      created_at: Date | string;
      event_id: string;
      event_title: string;
      hold_hours: number | string | null;
      when_label: string | null;
      location: string | null;
      kind: string | null;
      slug: string | null;
      starts_on: string | null;
      starts_at: Date | string | null;
      timezone: string | null;
      chapter_timezone: string | null;
      published: boolean | null;
      manage_message: string | null;
      contact_line: string | null;
      public_title: string | null;
    }>`
      select r.id, r.code, r.status, r.total_cents, r.purchaser_email, r.created_at, e.id as event_id,
             e.title as event_title, e.starts_at, e.timezone, c.timezone as chapter_timezone,
             i.when_label, i.location, i.kind, i.slug, i.starts_on, i.published,
             rp.manage_message, rp.hold_hours, c.contact_line, s.public_title
      from registrations r
      join events e on e.id = r.event_id and e.chapter_id = r.chapter_id
      join chapters c on c.id = r.chapter_id
      left join site_items i on i.id = e.public_item_id and i.chapter_id = e.chapter_id
      left join registration_pages rp on rp.event_id = e.id and rp.chapter_id = e.chapter_id
      left join site_settings s on s.chapter_id = r.chapter_id
      where r.chapter_id = ${chapterId} and r.manage_token_hash = ${hashInviteToken(token)}
      limit 1
    `;
    const row = rows[0];
    if (!row) return null;
    const open = await eventRegistrationOpen(sql, chapterId, row.event_id);
    const rawHours = row.hold_hours;
    const holdHours = rawHours == null || rawHours === "" ? null : Number(rawHours);
    const lapsed = row.status === "pending" && holdLapsed(row.created_at, new Date(), holdHours);
    const eventZone = (row.timezone ?? "").trim() || (row.chapter_timezone ?? "").trim();
    const whenText = eventWhenText({
      whenLabel: row.when_label,
      startsOn: row.starts_on,
      startsAt: row.starts_at,
      timeZone: eventZone,
    });
    let holdLabel: string | null = null;
    if (row.status === "pending" && !lapsed) {
      const deadline = holdDeadline(row.created_at, holdHours);
      const chapterZone = (row.chapter_timezone ?? "").trim() || eventZone;
      if (deadline && chapterZone) {
        try {
          holdLabel = holdUntilLabel(deadline, chapterZone);
        } catch {
          holdLabel = null;
        }
      }
    }
    const showPay = payLinkVisible({ open, status: row.status, lapsed });
    const payLinks = showPay
      ? await sql<{ payment_link: string | null }>`
      select t.payment_link
      from registration_attendees a
      join attendee_items ai on ai.attendee_id = a.id
      join ticket_types t on t.id = ai.ticket_type_id and t.chapter_id = a.chapter_id
      where a.registration_id = ${row.id}
        and a.chapter_id = ${chapterId}
        and a.cancelled_at is null
        and t.price_cents > 0
        and t.kind = 'admission'
      order by t.sort_order, t.name
      limit 1
    `
      : [];
    const link = showPay ? storedPaymentLink(payLinks[0]?.payment_link) : null;
    const people = await sql<{
      id: string;
      given_name: string;
      family_name: string;
      is_minor: boolean;
      consent_on_file: boolean;
      ticket_name: string | null;
    }>`
      select a.id, a.given_name, a.family_name, a.is_minor,
        exists (
          select 1 from guardian_consents g
          where g.attendee_id = a.id and g.chapter_id = a.chapter_id
        ) as consent_on_file,
        t.name as ticket_name
      from registration_attendees a
      left join attendee_items ai on ai.attendee_id = a.id
      left join ticket_types t on t.id = ai.ticket_type_id
      where a.registration_id = ${row.id} and a.chapter_id = ${chapterId} and a.cancelled_at is null
      order by a.given_name, a.family_name, a.id, t.sort_order, t.name
    `;
    const grouped = new Map<string, { id: string; name: string; tickets: string[]; needsConsent: boolean }>();
    for (const person of people) {
      const current = grouped.get(person.id) ?? {
        id: person.id,
        name: `${person.given_name} ${person.family_name}`.trim(),
        tickets: [],
        needsConsent: Boolean(person.is_minor) && person.consent_on_file !== true,
      };
      if (person.ticket_name) current.tickets.push(person.ticket_name);
      grouped.set(person.id, current);
    }
    return {
      eventTitle: row.event_title,
      when_label: whenText,
      ...(holdLabel ? { holdUntilLabel: holdLabel } : {}),
      location: row.location,
      calendarHref: calendarHref({
        kind: row.kind ?? "",
        slug: row.slug,
        starts_on: row.starts_on,
        published: row.published === null ? undefined : row.published,
      }),
      code: row.code,
      status: row.status,
      holdLapsed: lapsed,
      totalCents: asNumber(row.total_cents),
      payUrl: link ? payUrl(link, row.code, row.purchaser_email) : null,
      created_at: iso(row.created_at) ?? "",
      attendees: [...grouped.values()],
      appLinks: isActiveRegistration(row.status) && !lapsed && (await appLinksOffered(sql, chapterId, row.event_id)),
      manage_message: row.manage_message,
      contact_line: row.contact_line,
      public_title: row.public_title,
    };
  });
