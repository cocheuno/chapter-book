import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql, withSavepoint, withTransaction } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { csvRow } from "./csv";
import { eventWhenText, todayIn } from "./dates";
import { appLinksOffered, removeAppData } from "./attendee-app-data";
import { recordAudit } from "./audit";
import { issueConsentLink, readConsentDetail, recordPaperConsent } from "./consent";
import { nid } from "./ids";
import { assertAdmin, assertEditor, loadMember } from "./member";
import { composePersonName } from "./names";
import {
  CHANGES_TASK_PREFIX,
  pendingRoleKey,
  reviewForDesk,
  reviewUpdates,
  type ReviewField,
} from "@/lib/payments/person-sync";
import { consentDetailsPurgeOpen, eventLastDay } from "@/lib/payments/consent-rules";
import { newMailStatus, sendSoon } from "@/lib/mail/outbox";
import { pageUrlFromConfirmation, paymentReceivedSubject, paymentReceivedText } from "@/lib/payments/confirmation-text";
import {
  amountMismatch,
  parseStripePaymentId,
  paymentEntryError,
  paymentStateLabel,
  refundIdError,
} from "@/lib/payments/payment-link-rules";
import { parsePriceCents, seatsLeft } from "@/lib/payments/pricing";
import { mealCounts, partReleases, seatDrift } from "@/lib/payments/registration-desk";
import {
  ATTENDEE_ANSWER_COLUMNS,
  attendeeAnswerCells,
  attendeeView,
  badgePrintName,
  dietaryTagCounts,
  lodgingLabel,
  roomShareAnswer,
  personRoleKey,
  purgedDetails,
  readDetails,
  storedDietary,
} from "@/lib/payments/registration-details";
import {
  holdLapsed,
  paidAfterExpiryNote,
  payableStatus,
  restoredGuestStatus,
} from "@/lib/payments/registration-rules";

type Sql = Awaited<ReturnType<typeof getSql>>;

const nameField = z.string().trim().min(1).max(100);

function asNumber(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function isUniqueViolation(err: unknown): boolean {
  if (err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "23505") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate key|unique constraint|unique index|23505/i.test(msg);
}

function asNumberOrNull(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function canCancelUnpaid(status: string): boolean {
  return status === "free" || status === "pending";
}

function plusDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, (month || 1) - 1, day || 1));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function dueInSevenDays(timeZone: string): string {
  let today: string;
  try {
    today = todayIn(timeZone);
  } catch {
    today = todayIn("UTC");
  }
  return plusDays(today, 7);
}

function fullName(given: string, family: string): string {
  return `${given} ${family}`.trim();
}

function keptOrTyped(
  updates: readonly { field: ReviewField; typed: string }[],
  field: ReviewField,
  current: string | null,
): string | null {
  const found = updates.find((row) => row.field === field);
  return found ? found.typed : current;
}

async function completeChangesTask(sql: Sql, chapterId: string, eventId: string, personId: string) {
  await sql`
    update tasks set status = 'done'
    where chapter_id = ${chapterId}
      and event_id = ${eventId}
      and person_id = ${personId}
      and status = 'open'
      and title like ${`${CHANGES_TASK_PREFIX}%`}
  `;
}

function csvFile(header: string[], rows: unknown[][]): string {
  return [csvRow(header), ...rows.map((row) => csvRow(row))].join("\n");
}

async function editor(userId: string) {
  const member = await loadMember(userId);
  assertEditor(member.role);
  return member;
}

async function requireEvent(sql: Sql, chapterId: string, eventId: string) {
  const rows = await sql<{ id: string }>`
    select id from events
    where id = ${eventId} and chapter_id = ${chapterId}
  `;
  if (!rows[0]) throw new Error("Event not found");
  return rows[0];
}

/** Cancels one attendee, then releases one seat per distinct part. False when already cancelled. */
async function releaseAttendee(sql: Sql, chapterId: string, eventId: string, attendeeId: string): Promise<boolean> {
  const marked = await sql<{ id: string }>`
    update registration_attendees set cancelled_at = now()
    where id = ${attendeeId} and chapter_id = ${chapterId} and cancelled_at is null
    returning id
  `;
  if (!marked[0]) return false;
  const parts = await sql<{ part_id: string }>`
    select distinct tp.part_id
    from attendee_items ai
    join registration_attendees a on a.id = ai.attendee_id and a.chapter_id = ${chapterId}
    join ticket_type_parts tp on tp.ticket_type_id = ai.ticket_type_id
    join event_parts p on p.id = tp.part_id and p.chapter_id = a.chapter_id and p.event_id = ${eventId}
    where ai.attendee_id = ${attendeeId}
  `;
  for (const partId of Object.keys(partReleases(parts.map((part) => part.part_id)))) {
    const moved = await sql<{ id: string }>`
      update event_parts set taken = greatest(taken - 1, 0)
      where id = ${partId} and chapter_id = ${chapterId}
      returning id
    `;
    if (!moved[0]) {
      // The part is not in this chapter, so this click did not release a seat.
      continue;
    }
  }
  const flags = await sql<{ prior_guest_status: string | null; created_participation: boolean | null }>`
    select prior_guest_status, created_participation
    from registration_attendees
    where id = ${attendeeId} and chapter_id = ${chapterId}
  `;
  const nextStatus = restoredGuestStatus(
    flags[0]?.prior_guest_status ?? null,
    flags[0]?.created_participation === true,
  );
  await sql`
    update participations set guest_status = ${nextStatus}
    where chapter_id = ${chapterId}
      and registration_attendee_id = ${attendeeId}
      and guest_status in ('attending', 'no_response', 'waitlisted')
    returning id
  `;
  return true;
}

/** Puts an expired registration's people and seats back. Does not check capacity. */
async function reopenExpiredRegistration(
  sql: Sql,
  input: { chapterId: string; eventId: string; registrationId: string },
): Promise<{ overCapacity: boolean }> {
  const attendees = await sql<{ id: string }>`
    select id from registration_attendees
    where registration_id = ${input.registrationId}
      and chapter_id = ${input.chapterId}
      and cancelled_at is not null
  `;
  const touched = new Set<string>();
  for (const attendee of attendees) {
    const cleared = await sql<{ id: string }>`
      update registration_attendees set cancelled_at = null
      where id = ${attendee.id} and chapter_id = ${input.chapterId} and cancelled_at is not null
      returning id
    `;
    if (!cleared[0]) continue;
    const parts = await sql<{ part_id: string }>`
      select distinct tp.part_id
      from attendee_items ai
      join registration_attendees a on a.id = ai.attendee_id and a.chapter_id = ${input.chapterId}
      join ticket_type_parts tp on tp.ticket_type_id = ai.ticket_type_id
      join event_parts p on p.id = tp.part_id and p.chapter_id = a.chapter_id and p.event_id = ${input.eventId}
      where ai.attendee_id = ${attendee.id}
    `;
    for (const partId of Object.keys(partReleases(parts.map((part) => part.part_id)))) {
      const moved = await sql<{ id: string }>`
        update event_parts set taken = taken + 1
        where id = ${partId} and chapter_id = ${input.chapterId}
        returning id
      `;
      if (moved[0]) touched.add(partId);
    }
    await sql`
      update participations set guest_status = 'attending'
      where chapter_id = ${input.chapterId}
        and registration_attendee_id = ${attendee.id}
        and guest_status is distinct from 'attended'
    `;
  }
  let overCapacity = false;
  for (const partId of touched) {
    const rows = await sql<{ capacity: number | string | null; taken: number | string }>`
      select capacity, taken from event_parts
      where id = ${partId} and chapter_id = ${input.chapterId}
    `;
    const row = rows[0];
    if (row && row.capacity != null && asNumber(row.taken) > asNumber(row.capacity)) overCapacity = true;
  }
  return { overCapacity };
}

/**
 * Expires this event's pending registrations whose hold has lapsed.
 * Caller runs this inside a transaction, after locking the event.
 */
export async function expireLapsedHolds(
  sql: Sql,
  input: { chapterId: string; eventId: string; actor: string },
): Promise<number> {
  const pages = await sql<{ hold_hours: number | string | null }>`
    select hold_hours from registration_pages
    where event_id = ${input.eventId} and chapter_id = ${input.chapterId}
  `;
  const rawHours = pages[0]?.hold_hours;
  const holdHours = rawHours == null || rawHours === "" ? null : Number(rawHours);
  const pending = await sql<{ id: string; code: string; created_at: Date | string }>`
    select id, code, created_at
    from registrations
    where chapter_id = ${input.chapterId}
      and event_id = ${input.eventId}
      and status = 'pending'
    for update
  `;
  const now = new Date();
  let expired = 0;
  for (const row of pending) {
    if (!holdLapsed(row.created_at, now, holdHours)) continue;
    const saved = await sql<{ id: string }>`
      update registrations set status = 'expired'
      where id = ${row.id} and chapter_id = ${input.chapterId} and status = 'pending'
      returning id
    `;
    if (!saved[0]) continue;
    await cancelOpenAttendees(sql, input.chapterId, input.eventId, row.id);
    await cancelHeldMail(sql, input.chapterId, row.id);
    await recordAudit(sql, {
      chapterId: input.chapterId,
      actor: input.actor,
      action: "registration_hold_expired",
      entity: "registration",
      entityId: row.id,
      detail: { code: row.code },
    });
    expired += 1;
  }
  return expired;
}

async function cancelOpenAttendees(sql: Sql, chapterId: string, eventId: string, registrationId: string) {
  const rows = await sql<{ id: string }>`
    select id from registration_attendees
    where registration_id = ${registrationId} and chapter_id = ${chapterId} and cancelled_at is null
  `;
  let cancelled = 0;
  for (const row of rows) {
    if (await releaseAttendee(sql, chapterId, eventId, row.id)) cancelled += 1;
  }
  return cancelled;
}

/** Mail that has not gone out yet is no longer true once the registration changes. */
async function cancelHeldMail(sql: Sql, chapterId: string, registrationId: string) {
  await sql`
    update mail_outbox set status = 'cancelled', send_after = null
    where chapter_id = ${chapterId} and registration_id = ${registrationId}
      and status in ('held', 'queued', 'sending', 'failed')
    returning id
  `;
}

export const getRegistrationDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((eventId: string) => z.string().min(1).parse(eventId))
  .handler(async ({ context, data: eventId }) => {
    const member = await loadMember(context.userId);
    const sql = await getSql();
    const events = await sql<{
      id: string;
      title: string;
      slug: string | null;
      switch_on: boolean;
      starts_at: Date | string | null;
      ends_at: Date | string | null;
      timezone: string;
      hold_hours: number | string | null;
    }>`
      select e.id, e.title, i.slug, coalesce(rp.use_book_registration, false) as switch_on,
        e.starts_at, e.ends_at, e.timezone, rp.hold_hours
      from events e
      left join site_items i on i.id = e.public_item_id and i.chapter_id = e.chapter_id
      left join registration_pages rp on rp.event_id = e.id and rp.chapter_id = e.chapter_id
      where e.id = ${eventId} and e.chapter_id = ${member.chapterId}
    `;
    const event = events[0];
    if (!event) throw new Error("Event not found");

    const partRows = await sql<{
      id: string;
      title: string;
      capacity: number | null;
      held: number;
      taken: number;
      is_meal: boolean;
      sort_order: number;
    }>`
      select id, title, capacity, held, taken, is_meal, sort_order
      from event_parts
      where event_id = ${eventId} and chapter_id = ${member.chapterId}
      order by sort_order, title
    `;
    const pendingSeatRows = await sql<{ part_id: string; n: number }>`
      select p.id as part_id, count(distinct a.id)::int as n
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      join attendee_items ai on ai.attendee_id = a.id
      join ticket_type_parts tp on tp.ticket_type_id = ai.ticket_type_id
      join event_parts p on p.id = tp.part_id and p.chapter_id = a.chapter_id and p.event_id = r.event_id
      where a.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and a.cancelled_at is null
        and r.status = 'pending'
      group by p.id
    `;
    const pendingSeats: Record<string, number> = {};
    for (const row of pendingSeatRows) pendingSeats[row.part_id] = asNumber(row.n);
    const parts = partRows.map((part) => {
      const capacity = asNumberOrNull(part.capacity);
      const storedHeld = asNumber(part.held);
      const storedTaken = asNumber(part.taken);
      const held = pendingSeats[part.id] ?? 0;
      return {
        id: part.id,
        title: part.title,
        capacity,
        held,
        taken: Math.max(0, storedTaken - held),
        left: seatsLeft({ capacity, held: storedHeld, taken: storedTaken }),
        isMeal: Boolean(part.is_meal),
        sortOrder: asNumber(part.sort_order),
      };
    });

    const ticketRows = await sql<{ id: string; name: string; kind: string; count: number }>`
      select t.id, t.name, t.kind,
        count(distinct case
          when a.cancelled_at is null
            and r.status in ('free', 'paid', 'pending')
            and (
              r.status <> 'pending'
              or r.created_at + (coalesce(rp.hold_hours, 72) * interval '1 hour') >= now()
            )
          then a.id
        end)::int as count
      from ticket_types t
      left join attendee_items ai on ai.ticket_type_id = t.id
      left join registration_attendees a on a.id = ai.attendee_id and a.chapter_id = t.chapter_id
      left join registrations r
        on r.id = a.registration_id and r.chapter_id = a.chapter_id and r.event_id = t.event_id
      left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
      where t.chapter_id = ${member.chapterId} and t.event_id = ${eventId}
      group by t.id, t.name, t.kind, t.sort_order
      order by t.sort_order, t.name
    `;

    const countedRows = await sql<{ part_id: string; n: number }>`
      select p.id as part_id, count(distinct a.id)::int as n
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      join attendee_items ai on ai.attendee_id = a.id
      join ticket_type_parts tp on tp.ticket_type_id = ai.ticket_type_id
      join event_parts p on p.id = tp.part_id and p.chapter_id = a.chapter_id and p.event_id = r.event_id
      left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
      where a.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and a.cancelled_at is null
        and r.status in ('free', 'paid', 'pending')
        and (
          r.status <> 'pending'
          or r.created_at + (coalesce(rp.hold_hours, 72) * interval '1 hour') >= now()
        )
      group by p.id
    `;
    const counted: Record<string, number> = {};
    for (const row of countedRows) counted[row.part_id] = asNumber(row.n);

    const mealRows = await sql<{ attendee_id: string; part_id: string; part_title: string; dietary: string | null; details: unknown }>`
      select distinct a.id as attendee_id, p.id as part_id, p.title as part_title, a.dietary, a.details
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      join attendee_items ai on ai.attendee_id = a.id
      join ticket_type_parts tp on tp.ticket_type_id = ai.ticket_type_id
      join event_parts p on p.id = tp.part_id and p.chapter_id = a.chapter_id and p.event_id = r.event_id
      left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
      where a.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and a.cancelled_at is null
        and r.status in ('free', 'paid', 'pending')
        and (
          r.status <> 'pending'
          or r.created_at + (coalesce(rp.hold_hours, 72) * interval '1 hour') >= now()
        )
        and p.is_meal
    `;

    const registrationRows = await sql<{
      id: string;
      code: string;
      status: string;
      created_at: string;
      purchaser_name: string;
      purchaser_email: string;
      purchaser_phone: string | null;
      needs_review: string | null;
      total_cents: number | string;
    }>`
      select r.id, r.code, r.status,
        to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
        r.purchaser_name, r.purchaser_email, r.purchaser_phone, r.needs_review, r.total_cents
      from registrations r
      where r.chapter_id = ${member.chapterId} and r.event_id = ${eventId}
      order by r.created_at desc, r.id desc
    `;
    const paymentRows = await sql<{ registration_id: string; charges: number | string; refunds: number | string }>`
      select p.registration_id,
        coalesce(sum(case when p.kind = 'charge' then p.amount_cents else 0 end), 0)::int as charges,
        coalesce(sum(case when p.kind = 'refund' then p.amount_cents else 0 end), 0)::int as refunds
      from payments p
      join registrations r on r.id = p.registration_id and r.chapter_id = p.chapter_id
      where p.chapter_id = ${member.chapterId} and r.event_id = ${eventId}
      group by p.registration_id
    `;
    const netPaid = new Map(
      paymentRows.map((row) => [row.registration_id, asNumber(row.charges) - asNumber(row.refunds)]),
    );
    const chargeRows = await sql<{ registration_id: string; method: string; check_number: string | null }>`
      select distinct on (p.registration_id) p.registration_id, p.method, p.check_number
      from payments p
      join registrations r on r.id = p.registration_id and r.chapter_id = p.chapter_id
      where p.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and p.kind = 'charge'
      order by p.registration_id, p.happened_at desc, p.id desc
    `;
    const paidCharge = new Map(chargeRows.map((row) => [row.registration_id, row]));

    const attendeeRows = await sql<{
      id: string;
      registration_id: string;
      given_name: string;
      family_name: string;
      email: string | null;
      badge_affiliation: string | null;
      dietary: string | null;
      accessibility: string | null;
      cancelled_at: Date | string | null;
      review_changes: unknown;
      is_minor: boolean;
      consent_on_file: boolean;
      ticket_name: string | null;
      details: unknown;
      emergency_name: string | null;
      emergency_phone: string | null;
    }>`
      select a.id, a.registration_id, a.given_name, a.family_name, a.email, a.badge_affiliation,
        a.dietary, a.accessibility, a.cancelled_at, a.review_changes, a.is_minor,
        exists (
          select 1 from guardian_consents g
          where g.attendee_id = a.id and g.chapter_id = a.chapter_id
        ) as consent_on_file,
        t.name as ticket_name, a.details, a.emergency_name, a.emergency_phone
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      left join attendee_items ai on ai.attendee_id = a.id
      left join ticket_types t on t.id = ai.ticket_type_id and t.chapter_id = a.chapter_id
      where a.chapter_id = ${member.chapterId} and r.event_id = ${eventId}
      order by a.given_name, a.family_name, a.id, t.sort_order, t.name
    `;

    const mailRows = await sql<{ registration_id: string; status: string }>`
      select distinct on (m.registration_id) m.registration_id, m.status
      from mail_outbox m
      join registrations r on r.id = m.registration_id and r.chapter_id = m.chapter_id
      where m.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and m.template_key in ('registration_confirmation', 'registration_paid')
      order by m.registration_id, m.created_at desc, m.id desc
    `;
    const confirmation = new Map(mailRows.map((row) => [row.registration_id, row.status]));

    const attendeesByRegistration = new Map<
      string,
      {
        id: string;
        givenName: string;
        familyName: string;
        email: string | null;
        badgeAffiliation: string | null;
        dietary: string | null;
        accessibility: string | null;
        tickets: string[];
        cancelled: boolean;
        review: boolean;
        changes: ReturnType<typeof reviewForDesk>["lines"];
        changesWaiting: boolean;
        isMinor: boolean;
        consentOnFile: boolean;
        details: ReturnType<typeof readDetails>;
        emergencyName: string | null;
        emergencyPhone: string | null;
      }[]
    >();
    for (const row of attendeeRows) {
      const list = attendeesByRegistration.get(row.registration_id) ?? [];
      let attendee = list.find((item) => item.id === row.id);
      if (!attendee) {
        const deskReview = reviewForDesk(member.role, row.review_changes);
        attendee = {
          id: row.id,
          givenName: row.given_name,
          familyName: row.family_name,
          email: row.email,
          badgeAffiliation: row.badge_affiliation,
          dietary: row.dietary,
          accessibility: row.accessibility,
          tickets: [],
          cancelled: row.cancelled_at != null,
          review: row.review_changes != null,
          changes: deskReview.lines,
          changesWaiting: deskReview.waiting,
          isMinor: Boolean(row.is_minor),
          consentOnFile: row.consent_on_file === true,
          details: readDetails(row.details),
          emergencyName: row.emergency_name,
          emergencyPhone: row.emergency_phone,
        };
        list.push(attendee);
        attendeesByRegistration.set(row.registration_id, list);
      }
      if (row.ticket_name) attendee.tickets.push(row.ticket_name);
    }

    const now = new Date();
    const rawHours = event.hold_hours;
    const holdHours = rawHours == null || rawHours === "" ? null : Number(rawHours);
    const lapsed = (status: string, createdAt: string) =>
      status === "pending" && holdLapsed(createdAt, now, holdHours);
    const activeRows = registrationRows.filter(
      (row) =>
        (row.status === "free" || row.status === "paid" || row.status === "pending") &&
        !lapsed(row.status, row.created_at),
    );
    const dayAgo = now.getTime() - 24 * 60 * 60 * 1000;
    const sinceYesterday = activeRows.filter((row) => {
      const created = Date.parse(row.created_at);
      return Number.isFinite(created) && created >= dayAgo;
    }).length;
    const activeIds = new Set(activeRows.map((row) => row.id));
    const activeAttendeeIds = new Set<string>();
    for (const row of attendeeRows) {
      if (row.cancelled_at != null) continue;
      if (!activeIds.has(row.registration_id)) continue;
      activeAttendeeIds.add(row.id);
    }

    return {
      event: {
        id: event.id,
        title: event.title,
        slug: event.slug,
        switchOn: Boolean(event.switch_on),
        appOn: await appLinksOffered(sql, member.chapterId, event.id),
        purgeReady: consentDetailsPurgeOpen(
          eventLastDay(event.starts_at, event.ends_at, event.timezone),
          (() => {
            try {
              return todayIn(event.timezone);
            } catch {
              return "";
            }
          })(),
        ),
      },
      role: member.role,
      parts,
      tickets: ticketRows.map((ticket) => ({
        id: ticket.id,
        name: ticket.name,
        kind: ticket.kind,
        count: asNumber(ticket.count),
      })),
      meals: mealCounts(
        mealRows.map((row) => ({
          partId: row.part_id,
          partTitle: row.part_title,
          dietary: storedDietary(readDetails(row.details)?.dietaryTags ?? [], row.dietary),
        })),
      ),
      drift: seatDrift(
        partRows.map((part) => ({ id: part.id, title: part.title, taken: asNumber(part.taken) })),
        counted,
      ),
      registrations: registrationRows.map((row) => {
        const attendees = (attendeesByRegistration.get(row.id) ?? []).map((attendee) =>
          attendeeView(member.role, attendee),
        );
        const shared = {
          id: row.id,
          code: row.code,
          status: row.status,
          holdLapsed: lapsed(row.status, row.created_at),
          createdAt: row.created_at,
          purchaserName: row.purchaser_name,
          totalCents: asNumber(row.total_cents),
          netPaidCents: netPaid.get(row.id) ?? 0,
          confirmationStatus: confirmation.get(row.id) ?? null,
          paidMethod: paidCharge.get(row.id)?.method ?? null,
          paidCheckNumber: paidCharge.get(row.id)?.check_number ?? null,
          attendees,
        };
        if (member.role !== "admin" && member.role !== "editor") return shared;
        return {
          ...shared,
          purchaserEmail: row.purchaser_email,
          purchaserPhone: row.purchaser_phone,
          needsReview: row.needs_review,
        };
      }),
      totals: {
        activeRegistrations: activeRows.length,
        activeAttendees: activeAttendeeIds.size,
        sinceYesterday,
      },
    };
  });

export const cancelAttendee = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), attendeeId: z.string().min(1) }).parse)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    const found = await sql<{ registration_id: string }>`
      select r.id as registration_id
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      where a.id = ${data.attendeeId} and a.chapter_id = ${member.chapterId} and r.event_id = ${data.eventId}
    `;
    const located = found[0];
    if (!located) throw new Error("Attendee not found.");
    return withTransaction(async (tx) => {
      const locked = await tx<{ id: string }>`
        select id from registrations where id = ${located.registration_id} and chapter_id = ${member.chapterId} for update
      `;
      if (!locked[0]) throw new Error("Attendee not found.");
      const rows = await tx<{
        id: string;
        registration_id: string;
        status: string;
        code: string;
        cancelled_at: Date | string | null;
      }>`
        select a.id, r.id as registration_id, r.status, r.code, a.cancelled_at
        from registration_attendees a
        join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
        where a.id = ${data.attendeeId} and a.chapter_id = ${member.chapterId} and r.event_id = ${data.eventId}
      `;
      const attendee = rows[0];
      if (!attendee) throw new Error("Attendee not found.");
      if (attendee.status === "cancelled" || attendee.cancelled_at) return { ok: true as const };
      if (!canCancelUnpaid(attendee.status)) {
        throw new Error("Only free registrations can be cancelled here for now.");
      }
      const released = await releaseAttendee(tx, member.chapterId, data.eventId, attendee.id);
      if (!released) return { ok: true as const };
      const remaining = await tx<{ n: number }>`
        select count(*)::int as n from registration_attendees
        where registration_id = ${attendee.registration_id}
          and chapter_id = ${member.chapterId}
          and cancelled_at is null
      `;
      if (asNumber(remaining[0]?.n) === 0) {
        const closed = await tx<{ id: string }>`
          update registrations set status = 'cancelled', cancelled_at = now()
          where id = ${attendee.registration_id} and chapter_id = ${member.chapterId}
            and status in ('free', 'pending')
          returning id
        `;
        if (closed[0]) {
          await cancelHeldMail(tx, member.chapterId, attendee.registration_id);
          await recordAudit(tx, {
            chapterId: member.chapterId,
            actor: member.userId,
            action: "registration_cancelled",
            entity: "registration",
            entityId: attendee.registration_id,
            detail: { code: attendee.code, attendees: 0, reason: "last attendee cancelled", eventId: data.eventId },
          });
        }
      }
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "attendee_cancelled",
        entity: "registration_attendee",
        entityId: attendee.id,
        detail: { code: attendee.code, registrationId: attendee.registration_id, eventId: data.eventId },
      });
      return { ok: true as const };
    });
  });

export const cancelRegistration = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), registrationId: z.string().min(1) }).parse)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    return withTransaction(async (tx) => {
      const locked = await tx<{ id: string }>`
        select id from registrations where id = ${data.registrationId} and chapter_id = ${member.chapterId} for update
      `;
      if (!locked[0]) throw new Error("Only free registrations can be cancelled here for now.");
      const rows = await tx<{ id: string; code: string; status: string; event_id: string }>`
        select id, code, status, event_id
        from registrations
        where id = ${data.registrationId} and chapter_id = ${member.chapterId}
      `;
      const current = rows[0];
      if (!current || current.event_id !== data.eventId) {
        throw new Error("Only free registrations can be cancelled here for now.");
      }
      if (current.status === "cancelled") return { ok: true as const };
      if (!canCancelUnpaid(current.status)) throw new Error("Only free registrations can be cancelled here for now.");
      const saved = await tx<{ id: string; code: string }>`
        update registrations set status = 'cancelled', cancelled_at = now()
        where id = ${current.id}
          and chapter_id = ${member.chapterId}
          and event_id = ${data.eventId}
          and status in ('free', 'pending')
        returning id, code
      `;
      const registration = saved[0];
      if (!registration) throw new Error("Only free registrations can be cancelled here for now.");
      const attendees = await cancelOpenAttendees(tx, member.chapterId, data.eventId, registration.id);
      await cancelHeldMail(tx, member.chapterId, registration.id);
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "registration_cancelled",
        entity: "registration",
        entityId: registration.id,
        detail: { code: registration.code, attendees, eventId: data.eventId },
      });
      return { ok: true as const };
    });
  });

export const renameAttendee = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      attendeeId: z.string().min(1),
      givenName: nameField,
      familyName: nameField,
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    return withTransaction(async (tx) => {
      const rows = await tx<{
        id: string;
        given_name: string;
        family_name: string;
        person_id: string | null;
        code: string;
      }>`
        select a.id, a.given_name, a.family_name, a.person_id, r.code
        from registration_attendees a
        join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
        where a.id = ${data.attendeeId}
          and a.chapter_id = ${member.chapterId}
          and a.cancelled_at is null
          and r.event_id = ${data.eventId}
          and r.status in ('free', 'paid', 'pending')
      `;
      const current = rows[0];
      if (!current) throw new Error("Attendee not found.");
      const saved = await tx<{ id: string }>`
        update registration_attendees set given_name = ${data.givenName}, family_name = ${data.familyName}
        where id = ${current.id} and chapter_id = ${member.chapterId} and cancelled_at is null
        returning id
      `;
      if (!saved[0]) throw new Error("Attendee not found.");
      const from = fullName(current.given_name, current.family_name);
      const to = fullName(data.givenName, data.familyName);
      await tx`
        insert into tasks (id, chapter_id, title, due_on, status, event_id, person_id, hat)
        values (
          ${nid()}, ${member.chapterId},
          ${`Registration ${current.code}: ${from} renamed to ${to}. Check the person record.`},
          ${dueInSevenDays(member.timezone)}, ${"open"}, ${data.eventId}, ${current.person_id}, ${"secretary"}
        )
      `;
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "attendee_renamed",
        entity: "registration_attendee",
        entityId: current.id,
        detail: { code: current.code, from, to, eventId: data.eventId },
      });
      return { id: current.id };
    });
  });

export const markRegistrationPaid = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      registrationId: z.string().min(1),
      amount: z.string().max(40),
      method: z.enum(["stripe", "check", "cash"]).default("stripe"),
      stripePaymentId: z.string().max(80).optional().default(""),
      checkNumber: z.string().trim().max(40).optional(),
      note: z.string().trim().max(200).optional(),
      amountConfirmed: z.boolean().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const amountCents = parsePriceCents(data.amount);
    if (amountCents == null) throw new Error("Enter a price like 25 or 25.50.");
    const method = data.method;
    const entryError = paymentEntryError({
      method,
      stripePaymentId: data.stripePaymentId,
      checkNumber: data.checkNumber ?? "",
      note: data.note ?? "",
    });
    if (entryError) throw new Error(entryError);
    const stripePayment = method === "stripe" ? parseStripePaymentId(data.stripePaymentId) : null;
    if (method === "stripe" && !stripePayment) throw new Error("Enter the Stripe payment ID (it starts with pi_).");
    const note = data.note?.trim() ? data.note.trim() : null;
    const checkNumber = method === "check" ? (data.checkNumber ?? "").trim() : null;
    const paidMailId = nid();
    const saved = await withTransaction(async (tx) => {
      const event = await tx<{ id: string }>`
        select id from events where id = ${data.eventId} and chapter_id = ${member.chapterId} for update
      `;
      if (!event[0]) throw new Error("Event not found");
      const locked = await tx<{ id: string }>`
        select id from registrations where id = ${data.registrationId} and chapter_id = ${member.chapterId} for update
      `;
      if (!locked[0]) throw new Error("This registration is not awaiting payment.");
      const rows = await tx<{
        id: string;
        code: string;
        status: string;
        total_cents: number | string;
        currency: string;
        event_id: string;
        purchaser_name: string;
        purchaser_email: string;
        purchaser_person_id: string | null;
      }>`
        select id, code, status, total_cents, currency, event_id,
          purchaser_name, purchaser_email, purchaser_person_id
        from registrations
        where id = ${data.registrationId} and chapter_id = ${member.chapterId}
      `;
      const current = rows[0];
      if (!current || current.event_id !== data.eventId || !payableStatus(current.status)) {
        throw new Error("This registration is not awaiting payment.");
      }
      const expectedCents = asNumber(current.total_cents);
      if (data.amountConfirmed !== true) {
        const mismatch = amountMismatch(expectedCents, amountCents);
        if (mismatch) throw new Error(mismatch);
      }
      if (method === "stripe" && stripePayment) {
        const existing = await tx<{ code: string }>`
          select r.code
          from payments p
          join registrations r on r.id = p.registration_id and r.chapter_id = p.chapter_id
          where p.chapter_id = ${member.chapterId}
            and (p.stripe_payment_intent_id = ${stripePayment.id} or p.stripe_charge_id = ${stripePayment.id})
          limit 1
        `;
        if (existing[0]) {
          throw new Error(`That Stripe payment is already recorded for registration ${existing[0].code}.`);
        }
      }
      const expired = current.status === "expired";
      const reopened = expired
        ? await reopenExpiredRegistration(tx, {
            chapterId: member.chapterId,
            eventId: data.eventId,
            registrationId: current.id,
          })
        : null;
      try {
        await withSavepoint(tx, async () => {
          await tx`
            insert into payments (
              id, chapter_id, registration_id, kind, method, amount_cents, currency, recorded_by, note,
              check_number, stripe_payment_intent_id, stripe_charge_id
            ) values (
              ${nid()}, ${member.chapterId}, ${current.id}, ${"charge"}, ${method},
              ${amountCents}, ${current.currency || "usd"}, ${member.userId}, ${note},
              ${checkNumber},
              ${stripePayment?.column === "stripe_payment_intent_id" ? stripePayment.id : null},
              ${stripePayment?.column === "stripe_charge_id" ? stripePayment.id : null}
            )
          `;
        });
      } catch (err) {
        if (method === "stripe" && isUniqueViolation(err)) {
          throw new Error("That Stripe payment is already recorded for another registration.");
        }
        throw err;
      }
      const saved = expired
        ? await tx<{ id: string }>`
            update registrations
            set status = 'paid', paid_at = now(), needs_review = ${paidAfterExpiryNote(reopened?.overCapacity === true)}
            where id = ${current.id} and chapter_id = ${member.chapterId} and status in ('pending','expired')
            returning id
          `
        : await tx<{ id: string }>`
            update registrations
            set status = 'paid', paid_at = now()
            where id = ${current.id} and chapter_id = ${member.chapterId} and status in ('pending','expired')
            returning id
          `;
      if (!saved[0]) throw new Error("This registration is not awaiting payment.");
      const eventRows = await tx<{
        title: string;
        starts_at: Date | string | null;
        timezone: string | null;
        chapter_timezone: string | null;
        contact_line: string | null;
        when_label: string | null;
        location: string | null;
        starts_on: string | null;
      }>`
        select e.title, e.starts_at, e.timezone, c.timezone as chapter_timezone, c.contact_line,
          i.when_label, i.location, i.starts_on
        from events e
        join chapters c on c.id = e.chapter_id
        left join site_items i on i.id = e.public_item_id and i.chapter_id = e.chapter_id
        where e.id = ${data.eventId} and e.chapter_id = ${member.chapterId}
      `;
      const eventRow = eventRows[0];
      const attendeeRows = await tx<{ given_name: string; family_name: string }>`
        select given_name, family_name
        from registration_attendees
        where registration_id = ${current.id} and chapter_id = ${member.chapterId} and cancelled_at is null
        order by given_name, family_name, id
      `;
      const confirmations = await tx<{ text_body: string }>`
        select text_body from mail_outbox
        where chapter_id = ${member.chapterId} and registration_id = ${current.id}
          and template_key = 'registration_confirmation'
        order by created_at desc, id desc
        limit 1
      `;
      await cancelHeldMail(tx, member.chapterId, current.id);
      if (eventRow) {
        const eventZone = (eventRow.timezone ?? "").trim() || (eventRow.chapter_timezone ?? "").trim();
        await tx`
          insert into mail_outbox (
            id, chapter_id, stream, template_key, to_address, to_name, person_id, registration_id,
            subject, text_body, status
          ) values (
            ${paidMailId}, ${member.chapterId}, ${"transactional"}, ${"registration_paid"},
            ${current.purchaser_email}, ${current.purchaser_name}, ${current.purchaser_person_id}, ${current.id},
            ${paymentReceivedSubject(eventRow.title)},
            ${paymentReceivedText({
              purchaserName: current.purchaser_name,
              amountCents,
              eventTitle: eventRow.title,
              code: current.code,
              names: attendeeRows.map((person) => `${person.given_name} ${person.family_name}`.trim()),
              whenLabel: eventWhenText({
                whenLabel: eventRow.when_label,
                startsOn: eventRow.starts_on,
                startsAt: eventRow.starts_at,
                timeZone: eventZone,
              }),
              location: eventRow.location,
              contactLine: eventRow.contact_line,
              pageUrl: pageUrlFromConfirmation(confirmations[0]?.text_body),
            })},
            ${newMailStatus()}
          )
        `;
      }
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "registration_marked_paid",
        entity: "registration",
        entityId: current.id,
        detail: {
          code: current.code,
          eventId: data.eventId,
          expectedCents,
          amountCents,
          method,
          ...(method === "check" && checkNumber ? { checkNumber } : {}),
          ...(method === "stripe" && stripePayment ? { stripePaymentId: stripePayment.id } : {}),
          ...(expired ? { afterExpiry: true, overCapacity: reopened?.overCapacity === true } : {}),
        },
      });
      return { ok: true as const };
    });
    await sendSoon(paidMailId);
    return saved;
  });

export const clearRegistrationReview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      registrationId: z.string().min(1),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    return withTransaction(async (tx) => {
      const saved = await tx<{ id: string; code: string }>`
        update registrations set needs_review = null
        where id = ${data.registrationId}
          and chapter_id = ${member.chapterId}
          and event_id = ${data.eventId}
        returning id, code
      `;
      if (!saved[0]) throw new Error("Registration not found.");
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "registration_review_cleared",
        entity: "registration",
        entityId: saved[0].id,
        detail: { code: saved[0].code, eventId: data.eventId },
      });
      return { ok: true as const };
    });
  });

export const refundRegistration = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      registrationId: z.string().min(1),
      stripeRefundId: z.string().max(80).optional(),
      checkNumber: z.string().trim().max(40).optional(),
      note: z.string().trim().max(200).optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const refundId = (data.stripeRefundId ?? "").trim();
    const checkNumber = (data.checkNumber ?? "").trim() || null;
    const refundNote = (data.note ?? "").trim() || null;
    return withTransaction(async (tx) => {
      const locked = await tx<{ id: string }>`
        select id from registrations where id = ${data.registrationId} and chapter_id = ${member.chapterId} for update
      `;
      if (!locked[0]) throw new Error("This registration is not paid.");
      const rows = await tx<{
        id: string;
        code: string;
        status: string;
        total_cents: number | string;
        currency: string;
        event_id: string;
      }>`
        select id, code, status, total_cents, currency, event_id
        from registrations
        where id = ${data.registrationId} and chapter_id = ${member.chapterId}
      `;
      const current = rows[0];
      if (!current || current.event_id !== data.eventId) throw new Error("This registration is not paid.");
      if (current.status === "refunded") return { ok: true as const };
      if (current.status !== "paid") throw new Error("This registration is not paid.");
      const charges = await tx<{ method: string }>`
        select method from payments
        where registration_id = ${current.id} and chapter_id = ${member.chapterId} and kind = 'charge'
        order by happened_at desc, id desc
        limit 1
      `;
      const paidMethod = charges[0]?.method === "check" || charges[0]?.method === "cash" ? charges[0].method : "stripe";
      if (paidMethod === "stripe") {
        const refundError = refundIdError(refundId);
        if (refundError) throw new Error(refundError);
        if (refundId) {
          const recorded = await tx<{ id: string }>`
            select id from payments
            where chapter_id = ${member.chapterId} and stripe_refund_id = ${refundId}
            limit 1
          `;
          if (recorded[0]) throw new Error("That Stripe refund is already recorded.");
        }
      } else if (refundId) {
        throw new Error("Leave the Stripe refund ID empty for a check or cash refund.");
      }
      const sums = await tx<{ charges: number | string; refunds: number | string }>`
        select
          coalesce(sum(case when kind = 'charge' then amount_cents else 0 end), 0)::int as charges,
          coalesce(sum(case when kind = 'refund' then amount_cents else 0 end), 0)::int as refunds
        from payments
        where registration_id = ${current.id} and chapter_id = ${member.chapterId}
      `;
      const amountCents = Math.max(0, asNumber(sums[0]?.charges) - asNumber(sums[0]?.refunds));
      if (paidMethod === "stripe") {
        await tx`
          insert into payments (
            id, chapter_id, registration_id, kind, method, amount_cents, currency, recorded_by, stripe_refund_id
          ) values (
            ${nid()}, ${member.chapterId}, ${current.id}, ${"refund"}, ${"stripe"},
            ${amountCents}, ${current.currency || "usd"}, ${member.userId}, ${refundId || null}
          )
        `;
      } else {
        await tx`
          insert into payments (
            id, chapter_id, registration_id, kind, method, amount_cents, currency, recorded_by,
            check_number, note, stripe_refund_id
          ) values (
            ${nid()}, ${member.chapterId}, ${current.id}, ${"refund"}, ${paidMethod},
            ${amountCents}, ${current.currency || "usd"}, ${member.userId},
            ${checkNumber}, ${refundNote}, ${null}
          )
        `;
      }
      const saved = await tx<{ id: string }>`
        update registrations set status = 'refunded'
        where id = ${current.id} and chapter_id = ${member.chapterId} and status = 'paid'
        returning id
      `;
      if (!saved[0]) throw new Error("This registration is not paid.");
      await cancelOpenAttendees(tx, member.chapterId, data.eventId, current.id);
      await cancelHeldMail(tx, member.chapterId, current.id);
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "registration_refunded",
        entity: "registration",
        entityId: current.id,
        detail: {
          code: current.code,
          amountCents,
          eventId: data.eventId,
          stripeRefundId: refundId || null,
          method: paidMethod,
        },
      });
      return { ok: true as const };
    });
  });

export const releaseLapsedHolds = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((eventId: string) => z.string().min(1).parse(eventId))
  .handler(async ({ context, data: eventId }) => {
    const member = await editor(context.userId);
    return withTransaction(async (tx) => {
      const locked = await tx<{ id: string }>`
        select id from events where id = ${eventId} and chapter_id = ${member.chapterId} for update
      `;
      if (!locked[0]) throw new Error("Event not found");
      const released = await expireLapsedHolds(tx, {
        chapterId: member.chapterId,
        eventId,
        actor: member.userId,
      });
      return { released };
    });
  });

export const applyRegistrationChanges = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      attendeeIds: z.array(z.string().min(1).max(64)).min(1).max(500),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const attendeeIds = [...new Set(data.attendeeIds)];
    return withTransaction(async (tx) => {
      await requireEvent(tx, member.chapterId, data.eventId);
      for (const attendeeId of attendeeIds) {
        const attendees = await tx<{
          id: string;
          person_id: string | null;
          review_changes: unknown;
          code: string;
        }>`
          select a.id, a.person_id, a.review_changes, r.code
          from registration_attendees a
          join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
          where a.id = ${attendeeId}
            and a.chapter_id = ${member.chapterId}
            and r.event_id = ${data.eventId}
          for update
        `;
        const attendee = attendees[0];
        if (!attendee) throw new Error("Attendee not found.");
        const updates = reviewUpdates(attendee.review_changes);
        const roleKey = personRoleKey(pendingRoleKey(attendee.review_changes));
        if (!attendee.person_id || (updates.length === 0 && !roleKey)) continue;
        const people = await tx<{
          id: string;
          forgotten_at: Date | string | null;
          display_name: string;
          given_name: string | null;
          family_name: string | null;
          religious_title: string | null;
          academic_title: string | null;
          honorific: string | null;
          middle_name: string | null;
          middle_initial: string | null;
          suffix: string | null;
          post_nominals: string | null;
          city: string | null;
          state: string | null;
          phone: string | null;
          dietary: string | null;
        }>`
          select id, forgotten_at, display_name, given_name, family_name,
            religious_title, academic_title, honorific, middle_name, middle_initial,
            suffix, post_nominals, city, state, phone, dietary
          from persons
          where id = ${attendee.person_id} and chapter_id = ${member.chapterId}
          for update
        `;
        const person = people[0];
        if (!person || person.forgotten_at) continue;
        if (updates.length > 0) {
          const given = keptOrTyped(updates, "given_name", person.given_name);
          const family = keptOrTyped(updates, "family_name", person.family_name);
          const religious = keptOrTyped(updates, "religious_title", person.religious_title);
          const academic = keptOrTyped(updates, "academic_title", person.academic_title);
          const nameChanged = updates.some((row) => row.field === "given_name" || row.field === "family_name");
          let displayName = person.display_name;
          if (nameChanged) {
            const composed = composePersonName({
              religiousTitle: religious,
              academicTitle: academic,
              honorific: person.honorific,
              givenName: given,
              familyName: family,
              middleName: person.middle_name,
              middleInitial: person.middle_initial,
              suffix: person.suffix,
              postNominals: person.post_nominals,
            }).trim();
            if (composed) displayName = composed;
          }
          const saved = await tx<{ id: string }>`
            update persons set
              given_name = ${given},
              family_name = ${family},
              religious_title = ${religious},
              academic_title = ${academic},
              city = ${keptOrTyped(updates, "city", person.city)},
              state = ${keptOrTyped(updates, "state", person.state)},
              phone = ${keptOrTyped(updates, "phone", person.phone)},
              dietary = ${keptOrTyped(updates, "dietary", person.dietary)},
              display_name = ${displayName}
            where id = ${person.id} and chapter_id = ${member.chapterId} and forgotten_at is null
            returning id
          `;
          if (!saved[0]) continue;
        }
        if (roleKey) {
          await tx`
            insert into person_roles (person_id, role_key) values (${person.id}, ${roleKey})
            on conflict do nothing
          `;
        }
        await tx`
          update registration_attendees set review_changes = null
          where id = ${attendee.id} and chapter_id = ${member.chapterId}
        `;
        await completeChangesTask(tx, member.chapterId, data.eventId, person.id);
        const fields: string[] = updates.map((row) => row.field);
        if (roleKey) fields.push("role");
        await recordAudit(tx, {
          chapterId: member.chapterId,
          actor: member.userId,
          action: "registration_changes_applied",
          entity: "person",
          entityId: person.id,
          detail: { code: attendee.code, fields },
        });
      }
      return { ok: true as const };
    });
  });

export const dismissRegistrationChanges = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), attendeeId: z.string().min(1).max(64) }).parse)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    return withTransaction(async (tx) => {
      await requireEvent(tx, member.chapterId, data.eventId);
      const attendees = await tx<{
        id: string;
        person_id: string | null;
        review_changes: unknown;
        code: string;
      }>`
        select a.id, a.person_id, a.review_changes, r.code
        from registration_attendees a
        join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
        where a.id = ${data.attendeeId}
          and a.chapter_id = ${member.chapterId}
          and r.event_id = ${data.eventId}
        for update
      `;
      const attendee = attendees[0];
      if (!attendee) throw new Error("Attendee not found.");
      if (attendee.review_changes == null) return { ok: true as const };
      await tx`
        update registration_attendees set review_changes = null
        where id = ${attendee.id} and chapter_id = ${member.chapterId}
      `;
      if (attendee.person_id) await completeChangesTask(tx, member.chapterId, data.eventId, attendee.person_id);
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "registration_changes_dismissed",
        entity: "person",
        entityId: attendee.person_id,
        detail: { code: attendee.code },
      });
      return { ok: true as const };
    });
  });

export const getConfirmationEmail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), registrationId: z.string().min(1) }).parse)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    const registrations = await sql<{ id: string; code: string; status: string }>`
      select id, code, status from registrations
      where id = ${data.registrationId} and chapter_id = ${member.chapterId} and event_id = ${data.eventId}
    `;
    const registration = registrations[0];
    if (!registration) throw new Error("Registration not found.");
    if (registration.status === "refunded" || registration.status === "cancelled") {
      throw new Error(`This registration was ${registration.status}, so its confirmation is no longer true.`);
    }
    const rows = await sql<{ to_address: string; subject: string; text_body: string; status: string }>`
      select to_address, subject, text_body, status
      from mail_outbox
      where chapter_id = ${member.chapterId}
        and registration_id = ${registration.id}
        and template_key in ('registration_confirmation', 'registration_paid')
      order by created_at desc, id desc
      limit 1
    `;
    await recordAudit(sql, {
      chapterId: member.chapterId,
      actor: member.userId,
      action: "confirmation_viewed",
      entity: "registration",
      entityId: registration.id,
      detail: { code: registration.code, eventId: data.eventId },
    });
    const row = rows[0];
    if (!row) return null;
    return { to: row.to_address, subject: row.subject, body: row.text_body, status: row.status };
  });

async function exportAudit(sql: Sql, chapterId: string, actor: string, eventId: string, kind: string, rows: number) {
  await recordAudit(sql, {
    chapterId,
    actor,
    action: "export",
    entity: "event",
    entityId: eventId,
    detail: { kind, rows },
  });
}

export const exportRegistrationAttendees = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((eventId: string) => z.string().min(1).parse(eventId))
  .handler(async ({ context, data: eventId }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    await requireEvent(sql, member.chapterId, eventId);
    const rows = await sql<{
      code: string;
      registration_status: string;
      registered_at_utc: string;
      purchaser_name: string;
      purchaser_email: string;
      purchaser_phone: string | null;
      given_name: string;
      family_name: string;
      attendee_email: string | null;
      badge_affiliation: string | null;
      tickets: string | null;
      dietary: string | null;
      accessibility: string | null;
      attendee_status: string;
      details: unknown;
      is_minor: boolean;
      consent_on_file: boolean;
      emergency_name: string | null;
      emergency_phone: string | null;
      heard_from: string | null;
      news_opt_in: boolean;
    }>`
      select r.code, r.status as registration_status,
        to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as registered_at_utc,
        r.purchaser_name, r.purchaser_email, r.purchaser_phone,
        a.given_name, a.family_name, a.email as attendee_email, a.badge_affiliation,
        coalesce(string_agg(t.name, '; ' order by t.sort_order, t.name), '') as tickets,
        a.dietary, a.accessibility,
        case when a.cancelled_at is null then 'active' else 'cancelled' end as attendee_status,
        a.details, a.is_minor, a.emergency_name, a.emergency_phone, r.heard_from, r.news_opt_in,
        exists (
          select 1 from guardian_consents g
          where g.attendee_id = a.id and g.chapter_id = a.chapter_id
        ) as consent_on_file
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
      left join attendee_items ai on ai.attendee_id = a.id
      left join ticket_types t on t.id = ai.ticket_type_id and t.chapter_id = a.chapter_id
      where a.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and (
          r.status <> 'pending'
          or r.created_at + (coalesce(rp.hold_hours, 72) * interval '1 hour') >= now()
        )
      group by r.id, a.id
      order by r.created_at desc, r.id, a.family_name, a.given_name, a.id
    `;
    const csv = csvFile(
      [
        "code",
        "registration_status",
        "payment_state",
        "registered_at_utc",
        "purchaser_name",
        "purchaser_email",
        "purchaser_phone",
        "given_name",
        "family_name",
        "attendee_email",
        "badge_affiliation",
        "tickets",
        "dietary",
        "accessibility",
        "attendee_status",
        ...ATTENDEE_ANSWER_COLUMNS,
      ],
      rows.map((row) => [
        row.code,
        row.registration_status,
        paymentStateLabel(row.registration_status),
        row.registered_at_utc,
        row.purchaser_name,
        row.purchaser_email,
        row.purchaser_phone,
        row.given_name,
        row.family_name,
        row.attendee_email,
        row.badge_affiliation,
        row.tickets,
        row.dietary,
        row.accessibility,
        row.attendee_status,
        ...attendeeAnswerCells({
          details: readDetails(row.details),
          isMinor: row.is_minor === true,
          consentOnFile: row.consent_on_file === true,
          emergencyName: row.emergency_name,
          emergencyPhone: row.emergency_phone,
          heardFrom: row.heard_from,
          newsOptIn: row.news_opt_in === true,
        }),
      ]),
    );
    await exportAudit(sql, member.chapterId, member.userId, eventId, "attendees", rows.length);
    return { csv, filename: "registrations-attendees.csv" };
  });

export const exportCatererCounts = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((eventId: string) => z.string().min(1).parse(eventId))
  .handler(async ({ context, data: eventId }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    await requireEvent(sql, member.chapterId, eventId);
    const mealRows = await sql<{ attendee_id: string; part_id: string; part_title: string; dietary: string | null; details: unknown }>`
      select distinct a.id as attendee_id, p.id as part_id, p.title as part_title, a.dietary, a.details
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      join attendee_items ai on ai.attendee_id = a.id
      join ticket_type_parts tp on tp.ticket_type_id = ai.ticket_type_id
      join event_parts p on p.id = tp.part_id and p.chapter_id = a.chapter_id and p.event_id = r.event_id
      left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
      where a.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and a.cancelled_at is null
        and r.status in ('free', 'paid', 'pending')
        and (
          r.status <> 'pending'
          or r.created_at + (coalesce(rp.hold_hours, 72) * interval '1 hour') >= now()
        )
        and p.is_meal
    `;
    const counts = mealCounts(
      mealRows.map((row) => ({
        partId: row.part_id,
        partTitle: row.part_title,
        dietary: storedDietary(readDetails(row.details)?.dietaryTags ?? [], row.dietary),
      })),
    );
    const groups = new Map<string, { title: string; rows: typeof counts }>();
    for (const row of counts) {
      const group = groups.get(row.partId) ?? { title: row.partTitle, rows: [] };
      group.rows.push(row);
      groups.set(row.partId, group);
    }
    const body: unknown[][] = [];
    for (const group of groups.values()) {
      let total = 0;
      for (const row of group.rows) {
        body.push([row.partTitle, row.dietary, row.count]);
        total += row.count;
      }
      body.push([group.title, "Total", total]);
    }
    const tagRows = await sql<{ details: unknown }>`
      select a.details
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
      where a.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and a.cancelled_at is null
        and r.status in ('free', 'paid', 'pending')
        and (
          r.status <> 'pending'
          or r.created_at + (coalesce(rp.hold_hours, 72) * interval '1 hour') >= now()
        )
    `;
    for (const tag of dietaryTagCounts(tagRows.map((row) => readDetails(row.details)?.dietaryTags ?? []))) {
      body.push(["Dietary tag", tag.label, tag.count]);
    }
    const csv = csvFile(["meal", "dietary", "count"], body);
    await exportAudit(sql, member.chapterId, member.userId, eventId, "caterer", body.length);
    return { csv, filename: "registrations-caterer.csv" };
  });

export const exportBadges = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((eventId: string) => z.string().min(1).parse(eventId))
  .handler(async ({ context, data: eventId }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    await requireEvent(sql, member.chapterId, eventId);
    const rows = await sql<{
      given_name: string;
      family_name: string;
      badge_affiliation: string | null;
      code: string;
      tickets: string | null;
      details: unknown;
    }>`
      select a.given_name, a.family_name, a.badge_affiliation, a.details, r.code,
        coalesce(string_agg(t.name, '; ' order by t.sort_order, t.name), '') as tickets
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
      left join attendee_items ai on ai.attendee_id = a.id
      left join ticket_types t on t.id = ai.ticket_type_id and t.chapter_id = a.chapter_id
      where a.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and a.cancelled_at is null
        and r.status in ('free', 'paid', 'pending')
        and (
          r.status <> 'pending'
          or r.created_at + (coalesce(rp.hold_hours, 72) * interval '1 hour') >= now()
        )
      group by r.id, a.id
      order by a.family_name, a.given_name, a.id
    `;
    const csv = csvFile(
      ["given_name", "family_name", "badge_affiliation", "code", "tickets"],
      rows.map((row) => [
        badgePrintName(readDetails(row.details)?.badgeName, row.given_name),
        row.family_name,
        row.badge_affiliation,
        row.code,
        row.tickets,
      ]),
    );
    await exportAudit(sql, member.chapterId, member.userId, eventId, "badges", rows.length);
    return { csv, filename: "registrations-badges.csv" };
  });

export const exportHousingList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((eventId: string) => z.string().min(1).parse(eventId))
  .handler(async ({ context, data: eventId }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    await requireEvent(sql, member.chapterId, eventId);
    const rows = await sql<{
      given_name: string;
      family_name: string;
      email: string | null;
      purchaser_email: string;
      details: unknown;
    }>`
      select a.given_name, a.family_name, a.email, a.details, r.purchaser_email
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
      where a.chapter_id = ${member.chapterId}
        and r.event_id = ${eventId}
        and a.cancelled_at is null
        and r.status in ('free', 'paid', 'pending')
        and (
          r.status <> 'pending'
          or r.created_at + (coalesce(rp.hold_hours, 72) * interval '1 hour') >= now()
        )
      order by a.family_name, a.given_name, a.id
    `;
    const csv = csvFile(
      ["name", "email", "lodging", "nights", "room_share", "roommate", "parking", "wants_housing_info", "purchaser_email"],
      rows.map((row) => {
        const details = readDetails(row.details);
        return [
          fullName(row.given_name, row.family_name),
          row.email,
          lodgingLabel(details?.lodging),
          details?.nights.join("; ") ?? "",
          roomShareAnswer(details),
          details?.roommate ?? "",
          details ? (details.parking ? "Yes" : "No") : "",
          details ? (details.housingInfo ? "Yes" : "No") : "",
          row.purchaser_email,
        ];
      }),
    );
    await exportAudit(sql, member.chapterId, member.userId, eventId, "housing", rows.length);
    return { csv, filename: "registrations-housing.csv" };
  });

export const mintConsentLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), attendeeId: z.string().min(1).max(64) }).parse)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    const rows = await sql<{ id: string }>`
      select a.id
      from registration_attendees a
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      where a.id = ${data.attendeeId} and a.chapter_id = ${member.chapterId} and r.event_id = ${data.eventId}
    `;
    if (!rows[0]) throw new Error("Attendee not found.");
    const path = await issueConsentLink(sql, member.chapterId, data.attendeeId);
    return { path };
  });

export const markPaperConsent = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      attendeeId: z.string().min(1).max(64),
      guardianName: z.string().max(200),
      guardianPhone: z.string().max(40),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    return withTransaction(async (tx) => {
      const saved = await recordPaperConsent(tx, {
        chapterId: member.chapterId,
        eventId: data.eventId,
        attendeeId: data.attendeeId,
        guardianName: data.guardianName,
        guardianPhone: data.guardianPhone,
        receivedBy: member.userId,
      });
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "consent_received",
        entity: "registration_attendee",
        entityId: data.attendeeId,
        detail: { code: saved.code, method: "paper", eventId: data.eventId },
      });
      return { ok: true };
    });
  });

export const getConsentDetail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), attendeeId: z.string().min(1).max(64) }).parse)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    const detail = await readConsentDetail(sql, member.chapterId, data.eventId, data.attendeeId);
    if (detail) {
      await recordAudit(sql, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "consent_detail_viewed",
        entity: "registration_attendee",
        entityId: data.attendeeId,
        detail: { eventId: data.eventId },
      });
    }
    return detail;
  });

export const purgeConsentDetails = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1) }).parse)
  .handler(async ({ context, data }) => {
    const member = await loadMember(context.userId);
    assertAdmin(member.role);
    const sql = await getSql();
    const events = await sql<{ starts_at: Date | string | null; ends_at: Date | string | null; timezone: string }>`
      select starts_at, ends_at, timezone from events
      where id = ${data.eventId} and chapter_id = ${member.chapterId}
    `;
    const event = events[0];
    if (!event) throw new Error("Event not found");
    let today = "";
    try {
      today = todayIn(event.timezone);
    } catch {
      today = "";
    }
    if (!consentDetailsPurgeOpen(eventLastDay(event.starts_at, event.ends_at, event.timezone), today)) {
      throw new Error("Medical and emergency details stay until 30 days after the event.");
    }
    return withTransaction(async (tx) => {
      // guardian_phone is not null; a blank is the clear this package can store.
      const consents = await tx<{ id: string }>`
        update guardian_consents
        set medical_notes = null,
            emergency_name = null,
            emergency_phone = null,
            guardian_email = null,
            guardian_phone = '',
            signed_ip = null
        where chapter_id = ${member.chapterId}
          and attendee_id in (
            select a.id from registration_attendees a
            join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
            where r.event_id = ${data.eventId} and a.chapter_id = ${member.chapterId}
          )
        returning id
      `;
      const attendeeRows = await tx<{ id: string; details: unknown }>`
        select a.id, a.details
        from registration_attendees a
        join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
        where a.chapter_id = ${member.chapterId} and r.event_id = ${data.eventId}
      `;
      for (const row of attendeeRows) {
        const next = row.details == null ? null : purgedDetails(row.details);
        const detailsJson = next == null ? null : JSON.stringify(next);
        await tx`
          update registration_attendees
          set emergency_name = null,
              emergency_phone = null,
              dietary = null,
              accessibility = null,
              details = ${detailsJson}::jsonb
          where id = ${row.id} and chapter_id = ${member.chapterId}
        `;
      }
      await removeAppData(tx, member.chapterId, { eventId: data.eventId });
      const rsvps = await tx<{ id: string }>`
        update participations
        set dietary_for_this_event = null
        where chapter_id = ${member.chapterId}
          and event_id = ${data.eventId}
          and registration_attendee_id is not null
        returning id
      `;
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "consent_details_purged",
        entity: "event",
        entityId: data.eventId,
        detail: {
          eventId: data.eventId,
          consents: consents.length,
          attendees: attendeeRows.length,
          rsvps: rsvps.length,
        },
      });
      return { consents: consents.length, attendees: attendeeRows.length, rsvps: rsvps.length };
    });
  });
