/** Contacts and guest-list rows for a registration, used by sign-up and by a ticket transfer. Server only. */

import { withSavepoint, type Sql } from "@/lib/db";
import { holdLapsed, restoredGuestStatus } from "@/lib/payments/registration-rules";
import { nid } from "./ids";
import { composePersonName } from "./names";
import { findPersonByEmail } from "./person-emails";

export type PersonSnap = {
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

export type WebPerson = PersonSnap & { created: boolean; linkedByEmail: boolean };

export function isUniqueViolation(err: unknown): boolean {
  if (err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "23505") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate key|unique constraint|unique index|23505/i.test(msg);
}

export async function createWebPerson(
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

export async function personByEmail(sql: Sql, chapterId: string, email: string): Promise<PersonSnap | null> {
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

/**
 * The guest status to go back to if the new ticket is cancelled. A row may still say attending only
 * because of an unpaid ticket whose time ran out and that nobody has released yet.
 */
async function statusApartFromLapsedTicket(
  sql: Sql,
  row: { id: string; guest_status: string | null },
): Promise<string | null> {
  if (row.guest_status !== "attending") return row.guest_status;
  const tickets = await sql<{
    created_at: Date | string;
    hold_hours: number | string | null;
    prior_guest_status: string | null;
    created_participation: boolean;
  }>`
    select r.created_at, rp.hold_hours, a.prior_guest_status, a.created_participation
    from participations p
    join registration_attendees a on a.id = p.registration_attendee_id and a.chapter_id = p.chapter_id
    join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
    left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
    where p.id = ${row.id} and r.status = 'pending' and a.cancelled_at is null
  `;
  const ticket = tickets[0];
  if (!ticket) return row.guest_status;
  const hours = ticket.hold_hours == null || ticket.hold_hours === "" ? null : Number(ticket.hold_hours);
  if (!holdLapsed(ticket.created_at, new Date(), hours)) return row.guest_status;
  return restoredGuestStatus(ticket.prior_guest_status, ticket.created_participation);
}

export async function placeParticipation(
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
  if (existing[0]) return updateRow({ ...existing[0], guest_status: await statusApartFromLapsedTicket(sql, existing[0]) });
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
