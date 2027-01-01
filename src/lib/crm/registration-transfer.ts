/** Gives one attendee's ticket to a different person. Server only, inside a transaction. */

import type { Sql } from "@/lib/db";
import { transferredDetails } from "@/lib/payments/registration-details";
import { holdLapsed, restoredGuestStatus } from "@/lib/payments/registration-rules";
import { removeAppData } from "./attendee-app-data";
import { createWebPerson, isUniqueViolation, personByEmail, placeParticipation } from "./registration-people";

/** True when this contact or email has a ticket for the event that is good, or still waiting for payment. */
async function hasTicket(
  tx: Sql,
  input: { chapterId: string; eventId: string; personId: string | null; email: string | null; except: string },
): Promise<boolean> {
  const rows = await tx<{ status: string; created_at: Date | string; hold_hours: number | string | null }>`
    select r.status, r.created_at, rp.hold_hours
    from registration_attendees a
    join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
    left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
    where a.chapter_id = ${input.chapterId} and r.event_id = ${input.eventId} and a.id <> ${input.except}
      and r.status in ('free', 'paid', 'pending') and a.cancelled_at is null
      and (a.person_id = ${input.personId}::text or lower(a.email) = ${input.email}::text)
  `;
  const now = new Date();
  return rows.some((row) => {
    if (row.status !== "pending") return true;
    const hours = row.hold_hours == null || row.hold_hours === "" ? null : Number(row.hold_hours);
    return !holdLapsed(row.created_at, now, hours);
  });
}

/**
 * The new person gets their own contact (matched by email, or added), the guest-list row and the
 * ticket. Nothing the earlier holder typed stays on it. Call it with the event locked.
 */
export async function moveTicket(
  tx: Sql,
  input: {
    chapterId: string;
    eventId: string;
    attendeeId: string;
    givenName: string;
    familyName: string;
    email: string | null;
  },
): Promise<{ personId: string; fromPersonId: string | null; nameOnly: boolean }> {
  const { chapterId, eventId, attendeeId, email } = input;
  const rows = await tx<{
    person_id: string | null;
    is_minor: boolean;
    details: unknown;
    prior_guest_status: string | null;
    created_participation: boolean;
  }>`
    select person_id, is_minor, details, prior_guest_status, created_participation
    from registration_attendees
    where id = ${attendeeId} and chapter_id = ${chapterId} and cancelled_at is null
    for update
  `;
  const ticket = rows[0];
  if (!ticket) throw new Error("Attendee not found.");
  if (ticket.is_minor) throw new Error("A ticket for someone under 18 cannot be given to a different person.");
  const guests = await tx<{ id: string; guest_status: string | null }>`
    select id, guest_status from participations
    where chapter_id = ${chapterId} and event_id = ${eventId} and registration_attendee_id = ${attendeeId}
    for update
  `;
  if (guests.some((guest) => guest.guest_status === "attended")) {
    throw new Error("This ticket is already checked in. If that was a mistake, set the guest back to attending first.");
  }

  const ALREADY = "That person already has a ticket for this event.";
  if (email && (await hasTicket(tx, { chapterId, eventId, personId: null, email, except: attendeeId }))) {
    throw new Error(ALREADY);
  }
  let person: { id: string; created?: boolean } | null = email ? await personByEmail(tx, chapterId, email) : null;
  if (!person) {
    const typed = { givenName: input.givenName, familyName: input.familyName, email, phone: null };
    try {
      person = await createWebPerson(tx, chapterId, { ...typed, newsConsent: "no" });
    } catch (err) {
      if (!isUniqueViolation(err) || !email) throw err;
      person = await personByEmail(tx, chapterId, email);
      if (!person) throw err;
    }
  }
  const nameOnly = !email && person.created !== true;
  if (person.id === ticket.person_id) {
    throw new Error(
      email
        ? "That email belongs to the earlier ticket holder. Type the new person's email, or leave it blank."
        : "The earlier ticket holder has that name. Type the new person's email to tell them apart.",
    );
  }
  if (await hasTicket(tx, { chapterId, eventId, personId: person.id, email: null, except: attendeeId })) {
    throw new Error(nameOnly ? `${ALREADY} If this is someone else with the same name, type their email.` : ALREADY);
  }

  // The earlier holder's guest row goes back to what it was before the ticket, as when a ticket is cancelled.
  const back = restoredGuestStatus(ticket.prior_guest_status, ticket.created_participation);
  for (const guest of guests) {
    const open = guest.guest_status === null || ["attending", "no_response", "waitlisted"].includes(guest.guest_status);
    await tx`
      update participations set
        registration_attendee_id = null,
        checked_in_at = null,
        guest_status = ${open ? back : guest.guest_status},
        dietary_for_this_event = case when ${ticket.created_participation} then null else dietary_for_this_event end
      where id = ${guest.id} and chapter_id = ${chapterId}
    `;
  }
  await removeAppData(tx, chapterId, { attendeeId });
  const details = transferredDetails(ticket.details);
  await tx`
    update registration_attendees set
      given_name = ${input.givenName},
      family_name = ${input.familyName},
      email = ${email},
      person_id = ${person.id},
      badge_affiliation = null,
      grade = null,
      school_organization_id = null,
      dietary = null,
      accessibility = null,
      emergency_name = null,
      emergency_phone = null,
      review_changes = null,
      details = ${details ? JSON.stringify(details) : null}::jsonb
    where id = ${attendeeId} and chapter_id = ${chapterId}
  `;
  const participationId = await placeParticipation(tx, {
    chapterId,
    eventId,
    personId: person.id,
    attendeeId,
    dietary: null,
  });
  await tx`
    update registration_attendees set participation_id = ${participationId}
    where id = ${attendeeId} and chapter_id = ${chapterId}
  `;
  return { personId: person.id, fromPersonId: ticket.person_id, nameOnly };
}
