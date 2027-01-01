/**
 * Recording that a registration was paid. The desk uses it when staff mark one paid,
 * and the Stripe endpoint uses it when Stripe reports a card payment. Server only.
 */

import { getSql, withSavepoint, withTransaction } from "@/lib/db";
import { newMailStatus, sendSoon } from "@/lib/mail/outbox";
import { conferenceLines, type ConferenceInfo } from "@/lib/payments/conference-text";
import {
  pageUrlFromConfirmation,
  registeredSubject,
  registeredText,
  type PaymentMethod,
} from "@/lib/payments/confirmation-text";
import { partReleases } from "@/lib/payments/registration-desk";
import { paidAfterExpiryNote, payableStatus } from "@/lib/payments/registration-rules";
import { stripePaymentProblem, stripeTaskTitle, type StripePayment } from "@/lib/payments/stripe-event-rules";
import { recordAudit } from "./audit";
import { CHAPTER_TIME_ZONE, eventWhenText, todayIn, whenLabelFor } from "./dates";
import { nid } from "./ids";
import { publicOrigin } from "./page-head";
import { readPublicPage } from "./site";

type Sql = Awaited<ReturnType<typeof getSql>>;

function asNumber(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function isUniqueViolation(err: unknown): boolean {
  if (err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "23505") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate key|unique constraint|unique index|23505/i.test(msg);
}

export function chapterToday(timeZone: string | null | undefined): string {
  try {
    return todayIn(timeZone?.trim() || CHAPTER_TIME_ZONE);
  } catch {
    return todayIn(CHAPTER_TIME_ZONE);
  }
}

/**
 * What the event's public page says now. Read before the transaction that saves a payment or a free
 * registration, and null on any failure, so a problem with the page never stops either one.
 */
export async function readConferenceInfo(chapterId: string, eventId: string): Promise<ConferenceInfo | null> {
  try {
    const sql = await getSql();
    const rows = await sql<{ slug: string | null; timezone: string | null }>`
      select i.slug, e.timezone
      from events e
      join site_items i on i.id = e.public_item_id and i.chapter_id = e.chapter_id
      where e.id = ${eventId} and e.chapter_id = ${chapterId} and i.published
    `;
    const slug = rows[0]?.slug;
    if (!slug) return null;
    const page = await readPublicPage(sql, chapterId, slug, false);
    if (!page || page.canonicalSlug) return null;
    const origin = publicOrigin({
      PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN,
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
    });
    return {
      title: page.title,
      isConference: page.layout === "conference",
      subtitle: page.subtitle,
      summary: page.summary,
      whenLabel: page.when_label,
      location: page.location,
      pageUrl: origin ? `${origin}/p/${slug}` : null,
      program: page.program,
      sessionFacts: page.sessionFacts,
      timeZone: page.programTimeZone || rows[0]?.timezone || CHAPTER_TIME_ZONE,
      speakers: page.speakerLineup.map((person) => ({ name: person.name, role: person.role ?? null })),
      details: page.details,
    };
  } catch (err) {
    console.error("[payments] public page not read:", err instanceof Error ? err.message : String(err));
    return null;
  }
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

/** Mail that has not gone out yet is no longer true once the registration changes. */
export async function cancelHeldMail(sql: Sql, chapterId: string, registrationId: string) {
  await sql`
    update mail_outbox set status = 'cancelled', send_after = null
    where chapter_id = ${chapterId} and registration_id = ${registrationId}
      and status in ('held', 'queued', 'sending', 'failed')
    returning id
  `;
}

/**
 * Marks a pending or expired registration paid, and stores its receipt email.
 * The caller has locked the event and then the registration, and sends `mailId` after the commit.
 */
export async function recordPayment(
  tx: Sql,
  input: {
    chapterId: string;
    eventId: string;
    registrationId: string;
    /** An operator's id, or "stripe". */
    actor: string;
    amountCents: number;
    method: PaymentMethod;
    stripePayment: { column: "stripe_payment_intent_id" | "stripe_charge_id"; id: string } | null;
    checkNumber: string | null;
    note: string | null;
    mailId: string;
    conference: ConferenceInfo | null;
  },
): Promise<void> {
  const { chapterId, eventId, amountCents, method, stripePayment, checkNumber } = input;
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
    where id = ${input.registrationId} and chapter_id = ${chapterId}
  `;
  const current = rows[0];
  if (!current || current.event_id !== eventId || !payableStatus(current.status)) {
    throw new Error("This registration is not awaiting payment.");
  }
  if (method === "stripe" && stripePayment) {
    const existing = await tx<{ code: string }>`
      select r.code
      from payments p
      join registrations r on r.id = p.registration_id and r.chapter_id = p.chapter_id
      where p.chapter_id = ${chapterId}
        and (p.stripe_payment_intent_id = ${stripePayment.id} or p.stripe_charge_id = ${stripePayment.id})
      limit 1
    `;
    if (existing[0]) {
      throw new Error(`That Stripe payment is already recorded for registration ${existing[0].code}.`);
    }
  }
  const expired = current.status === "expired";
  const reopened = expired
    ? await reopenExpiredRegistration(tx, { chapterId, eventId, registrationId: current.id })
    : null;
  try {
    await withSavepoint(tx, async () => {
      await tx`
        insert into payments (
          id, chapter_id, registration_id, kind, method, amount_cents, currency, recorded_by, note,
          check_number, stripe_payment_intent_id, stripe_charge_id
        ) values (
          ${nid()}, ${chapterId}, ${current.id}, ${"charge"}, ${method},
          ${amountCents}, ${current.currency || "usd"}, ${input.actor}, ${input.note},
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
        where id = ${current.id} and chapter_id = ${chapterId} and status in ('pending','expired')
        returning id
      `
    : await tx<{ id: string }>`
        update registrations
        set status = 'paid', paid_at = now()
        where id = ${current.id} and chapter_id = ${chapterId} and status in ('pending','expired')
        returning id
      `;
  if (!saved[0]) throw new Error("This registration is not awaiting payment.");
  const eventRows = await tx<{
    title: string;
    starts_at: Date | string | null;
    timezone: string | null;
    chapter_timezone: string | null;
    chapter_name: string | null;
    contact_line: string | null;
    when_label: string | null;
    location: string | null;
    starts_on: string | null;
  }>`
    select e.title, e.starts_at, e.timezone, c.timezone as chapter_timezone, c.contact_line,
      coalesce(nullif(btrim(s.public_title), ''), c.name) as chapter_name,
      i.when_label, i.location, i.starts_on
    from events e
    join chapters c on c.id = e.chapter_id
    left join site_settings s on s.chapter_id = e.chapter_id
    left join site_items i on i.id = e.public_item_id and i.chapter_id = e.chapter_id
    where e.id = ${eventId} and e.chapter_id = ${chapterId}
  `;
  const eventRow = eventRows[0];
  const attendeeRows = await tx<{ id: string; given_name: string; family_name: string; ticket: string | null }>`
    select a.id, a.given_name, a.family_name, t.name as ticket
    from registration_attendees a
    left join attendee_items ai on ai.attendee_id = a.id
    left join ticket_types t on t.id = ai.ticket_type_id and t.chapter_id = a.chapter_id
    where a.registration_id = ${current.id} and a.chapter_id = ${chapterId} and a.cancelled_at is null
    order by a.given_name, a.family_name, a.id, t.sort_order, t.name
  `;
  const attendees = new Map<string, { name: string; tickets: string[] }>();
  for (const row of attendeeRows) {
    const person = attendees.get(row.id) ?? { name: `${row.given_name} ${row.family_name}`.trim(), tickets: [] };
    if (row.ticket) person.tickets.push(row.ticket);
    attendees.set(row.id, person);
  }
  const confirmations = await tx<{ text_body: string }>`
    select text_body from mail_outbox
    where chapter_id = ${chapterId} and registration_id = ${current.id}
      and template_key = 'registration_confirmation'
    order by created_at desc, id desc
    limit 1
  `;
  await cancelHeldMail(tx, chapterId, current.id);
  if (eventRow) {
    const eventZone = (eventRow.timezone ?? "").trim() || (eventRow.chapter_timezone ?? "").trim();
    await tx`
      insert into mail_outbox (
        id, chapter_id, stream, template_key, to_address, to_name, person_id, registration_id,
        subject, text_body, status
      ) values (
        ${input.mailId}, ${chapterId}, ${"transactional"}, ${"registration_paid"},
        ${current.purchaser_email}, ${current.purchaser_name}, ${current.purchaser_person_id}, ${current.id},
        ${registeredSubject(eventRow.title)},
        ${registeredText({
          purchaserName: current.purchaser_name,
          amountCents,
          method,
          checkNumber,
          paymentId: stripePayment?.id ?? null,
          paidOn: whenLabelFor(chapterToday(eventRow.chapter_timezone)) ?? "",
          chapterName: eventRow.chapter_name,
          eventTitle: eventRow.title,
          code: current.code,
          attendees: [...attendees.values()],
          whenLabel: eventWhenText({
            whenLabel: eventRow.when_label,
            startsOn: eventRow.starts_on,
            startsAt: eventRow.starts_at,
            timeZone: eventZone,
          }),
          location: eventRow.location,
          contactLine: eventRow.contact_line,
          pageUrl: pageUrlFromConfirmation(confirmations[0]?.text_body),
          conference: input.conference ? conferenceLines(input.conference) : [],
        })},
        ${newMailStatus()}
      )
    `;
  }
  await recordAudit(tx, {
    chapterId,
    actor: input.actor,
    action: "registration_marked_paid",
    entity: "registration",
    entityId: current.id,
    detail: {
      code: current.code,
      eventId,
      expectedCents: asNumber(current.total_cents),
      amountCents,
      method,
      ...(method === "check" && checkNumber ? { checkNumber } : {}),
      ...(method === "stripe" && stripePayment ? { stripePaymentId: stripePayment.id } : {}),
      ...(expired ? { afterExpiry: true, overCapacity: reopened?.overCapacity === true } : {}),
    },
  });
}

/**
 * Applies one payment Stripe reported. Stripe may send the same one again, or at the same moment
 * as another: each event id is handled once, and each payment is recorded once.
 * A payment that does not fit its registration changes nothing and becomes a task for the treasurer.
 * It throws only when Stripe should send the event again.
 */
export async function applyStripePayment(payment: StripePayment): Promise<"paid" | "known" | "task"> {
  const sql = await getSql();
  const chapters = await sql<{ id: string; timezone: string | null }>`
    select id, timezone from chapters order by created_at limit 1
  `;
  const chapter = chapters[0];
  if (!chapter) throw new Error("There is no chapter yet.");
  const found = payment.code
    ? await sql<{ id: string; event_id: string }>`
        select id, event_id from registrations where chapter_id = ${chapter.id} and code = ${payment.code}
      `
    : [];
  const target = found[0] ?? null;
  const conference = target ? await readConferenceInfo(chapter.id, target.event_id) : null;
  const mailId = nid();
  const result = await withTransaction(async (tx) => {
    const fresh = await tx<{ id: string }>`
      insert into stripe_events (id, type, processed_at) values (${payment.eventId}, ${payment.eventType}, now())
      on conflict (id) do nothing
      returning id
    `;
    if (!fresh[0]) return "known" as const;
    let registration: { status: string; totalCents: number; currency: string } | null = null;
    if (target) {
      await tx`select id from events where id = ${target.event_id} and chapter_id = ${chapter.id} for update`;
      const rows = await tx<{ status: string; total_cents: number | string; currency: string }>`
        select status, total_cents, currency from registrations
        where id = ${target.id} and chapter_id = ${chapter.id} for update
      `;
      const row = rows[0];
      if (row) registration = { status: row.status, totalCents: asNumber(row.total_cents), currency: row.currency };
    }
    if (payment.paymentId) {
      const recorded = await tx<{ id: string }>`
        select id from payments
        where chapter_id = ${chapter.id} and stripe_payment_intent_id = ${payment.paymentId}
        limit 1
      `;
      if (recorded[0]) return "known" as const;
    }
    const problem = stripePaymentProblem(payment, registration);
    if (problem || !target || !payment.paymentId) {
      const title = stripeTaskTitle(payment, problem ?? "");
      await tx`update stripe_events set error = ${title} where id = ${payment.eventId}`;
      await tx`
        insert into tasks (id, chapter_id, title, due_on, status, event_id, hat)
        select ${nid()}, ${chapter.id}, ${title}, ${chapterToday(chapter.timezone)}::date, ${"open"},
          ${target?.event_id ?? null}, ${"treasurer"}
        where not exists (select 1 from tasks where chapter_id = ${chapter.id} and title = ${title} and status = 'open')
      `;
      return "task" as const;
    }
    await recordPayment(tx, {
      chapterId: chapter.id,
      eventId: target.event_id,
      registrationId: target.id,
      actor: "stripe",
      amountCents: payment.amountCents,
      method: "stripe",
      stripePayment: { column: "stripe_payment_intent_id", id: payment.paymentId },
      checkNumber: null,
      note: null,
      mailId,
      conference,
    });
    return "paid" as const;
  });
  if (result === "paid") await sendSoon(mailId);
  return result;
}
