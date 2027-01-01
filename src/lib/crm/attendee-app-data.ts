/** Attendee-app queries used by registration, Forget and the after-event purge. Server only. */

import type { Sql } from "@/lib/db";

/** True when the registration page should offer app links. */
export async function appLinksOffered(sql: Sql, chapterId: string, eventId: string): Promise<boolean> {
  const rows = await sql<{ enabled: boolean }>`
    select enabled from attendee_apps where event_id = ${eventId} and chapter_id = ${chapterId}
  `;
  return rows[0]?.enabled === true;
}

/** Turns an event's app off for the after-event purge. Waits for a link that is being made, so none outlives it. */
export async function turnAppOff(tx: Sql, chapterId: string, eventId: string, actor: string): Promise<boolean> {
  const rows = await tx<{ event_id: string }>`
    update attendee_apps set enabled = false, updated_at = now(), updated_by = ${actor}
    where event_id = ${eventId} and chapter_id = ${chapterId} and enabled
    returning event_id
  `;
  return rows.length > 0;
}

/** For Forget, the after-event purge and a ticket given to someone else: the links, and what was typed in the app. */
export async function removeAppData(
  tx: Sql,
  chapterId: string,
  who: { personId: string } | { eventId: string } | { attendeeId: string },
): Promise<void> {
  const personId = "personId" in who ? who.personId : null;
  const eventId = "eventId" in who ? who.eventId : null;
  const attendeeId = "attendeeId" in who ? who.attendeeId : null;
  // Waits for anything these attendees are saving, so that it is deleted too.
  const rows = await tx<{ id: string }>`
    select a.id
    from registration_attendees a
    join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
    where a.chapter_id = ${chapterId} and (a.person_id = ${personId} or r.event_id = ${eventId} or a.id = ${attendeeId})
    order by a.id
    for update of a
  `;
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return;
  // Their photos, and reports of their comments, go with the comments.
  await tx`delete from attendee_comments where chapter_id = ${chapterId} and attendee_id = any(${ids}::text[])`;
  await tx`delete from attendee_comment_reports where chapter_id = ${chapterId} and attendee_id = any(${ids}::text[])`;
  await tx`
    delete from attendee_messages
    where chapter_id = ${chapterId} and (from_attendee_id = any(${ids}::text[]) or to_attendee_id = any(${ids}::text[]))
  `;
  await tx`
    delete from attendee_message_reports
    where chapter_id = ${chapterId} and (attendee_id = any(${ids}::text[]) or about_attendee_id = any(${ids}::text[]))
  `;
  await tx`
    delete from attendee_message_blocks
    where chapter_id = ${chapterId} and (attendee_id = any(${ids}::text[]) or blocked_attendee_id = any(${ids}::text[]))
  `;
  await tx`delete from attendee_inboxes where chapter_id = ${chapterId} and attendee_id = any(${ids}::text[])`;
  await tx`delete from attendee_app_links where chapter_id = ${chapterId} and attendee_id = any(${ids}::text[])`;
  await tx`delete from attendee_profiles where chapter_id = ${chapterId} and attendee_id = any(${ids}::text[])`;
}
