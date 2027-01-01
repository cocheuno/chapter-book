/** Attendee-app queries used by registration, Forget and the after-event purge. Server only. */

import type { Sql } from "@/lib/db";

/** True when the registration page should offer app links. */
export async function appLinksOffered(sql: Sql, chapterId: string, eventId: string): Promise<boolean> {
  const rows = await sql<{ enabled: boolean }>`
    select enabled from attendee_apps where event_id = ${eventId} and chapter_id = ${chapterId}
  `;
  return rows[0]?.enabled === true;
}

/** For Forget and the after-event purge: the links, and what the attendees typed in the app. */
export async function removeAppData(
  tx: Sql,
  chapterId: string,
  who: { personId: string } | { eventId: string },
): Promise<void> {
  const personId = "personId" in who ? who.personId : null;
  const eventId = "eventId" in who ? who.eventId : null;
  const rows = await tx<{ id: string }>`
    select a.id
    from registration_attendees a
    join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
    where a.chapter_id = ${chapterId} and (a.person_id = ${personId} or r.event_id = ${eventId})
  `;
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return;
  // Their photos, and reports of their comments, go with the comments.
  await tx`delete from attendee_comments where chapter_id = ${chapterId} and attendee_id = any(${ids}::text[])`;
  await tx`delete from attendee_comment_reports where chapter_id = ${chapterId} and attendee_id = any(${ids}::text[])`;
  await tx`delete from attendee_app_links where chapter_id = ${chapterId} and attendee_id = any(${ids}::text[])`;
  await tx`delete from attendee_profiles where chapter_id = ${chapterId} and attendee_id = any(${ids}::text[])`;
}
