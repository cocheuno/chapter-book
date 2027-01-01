/** The attendee a private app link belongs to. Server only. */

import { z } from "zod";
import { getSql, type Sql } from "@/lib/db";
import { holdLapsed } from "@/lib/payments/registration-rules";
import { APP_LINKS_KEPT, appAccess, type AppAccess } from "./attendee-app-rules";
import { nid } from "./ids";
import { hashInviteToken, newInviteToken } from "./operator-rules";

export const tokenField = z.string().trim().min(16).max(200);

export const NO_LINK = "This link does not open an app. Ask the chapter for a new one.";

const APP_IS_PRIVATE =
  "This person has made their app private. If they lost their link, they can ask the chapter for a new one.";

/** What the app calls an attendee. It never hands out attendee ids: a check-in code is made from one. */
export function personKey(attendeeId: string): string {
  return hashInviteToken(attendeeId).slice(0, 16);
}

export async function firstChapterId(sql: Sql): Promise<string | null> {
  const rows = await sql<{ id: string }>`select id from chapters order by created_at limit 1`;
  return rows[0]?.id ?? null;
}

export type AppSettings = {
  event_id: string;
  slug: string | null;
  directions: string | null;
  parking: string | null;
  map_url: string | null;
  comments_on: boolean;
  messages_on: boolean;
};

export type Holder = AppSettings & {
  attendee_id: string;
  given_name: string;
  family_name: string;
  email: string | null;
  is_minor: boolean;
  code: string;
  status: string;
  access: AppAccess;
};

/** The attendee a private link belongs to, or null when the link opens nothing. */
async function holderOf(sql: Sql, chapterId: string, token: string): Promise<Holder | null> {
  const rows = await sql<
    Omit<Holder, "access"> & {
      cancelled: boolean;
      created_at: string;
      hold_hours: number | string | null;
    }
  >`
    select a.id as attendee_id, a.given_name, a.family_name, a.email, a.is_minor,
           a.cancelled_at is not null as cancelled,
           r.code, r.status, rp.hold_hours,
           to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
           ap.event_id, i.slug, ap.directions, ap.parking, ap.map_url, ap.comments_on, ap.messages_on
    from attendee_app_links l
    join registration_attendees a on a.id = l.attendee_id and a.chapter_id = l.chapter_id
    join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
    join attendee_apps ap on ap.event_id = r.event_id and ap.chapter_id = r.chapter_id
    join events e on e.id = r.event_id and e.chapter_id = r.chapter_id
    left join site_items i on i.id = e.public_item_id and i.chapter_id = e.chapter_id
    left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
    where l.chapter_id = ${chapterId} and l.token_hash = ${hashInviteToken(token)} and ap.enabled
    limit 1
  `;
  const row = rows[0];
  if (!row) return null;
  const hours = row.hold_hours == null || row.hold_hours === "" ? null : Number(row.hold_hours);
  const access = appAccess({
    cancelled: row.cancelled,
    status: row.status,
    holdLapsed: holdLapsed(row.created_at, new Date(), hours),
    isMinor: row.is_minor,
  });
  return access ? { ...row, access } : null;
}

export async function openLink(token: string) {
  const sql = await getSql();
  const chapterId = await firstChapterId(sql);
  const holder = chapterId ? await holderOf(sql, chapterId, token) : null;
  return chapterId && holder ? { sql, chapterId, holder } : null;
}

/**
 * Holds the attendee's row, then checks that the link is still theirs. For saving what an attendee
 * typed: Forget, a transfer or the after-event purge may have closed the link a moment before.
 */
export async function holdLink(tx: Sql, chapterId: string, attendeeId: string, token: string): Promise<void> {
  await tx`select id from registration_attendees where id = ${attendeeId} and chapter_id = ${chapterId} for update`;
  const links = await tx<{ id: string }>`
    select id from attendee_app_links
    where chapter_id = ${chapterId} and attendee_id = ${attendeeId} and token_hash = ${hashInviteToken(token)}
  `;
  if (!links[0]) throw new Error(NO_LINK);
}

/** A new link. `replace` ends the attendee's other links; otherwise only the oldest past the limit end. */
export async function issueAppLink(tx: Sql, chapterId: string, attendeeId: string, replace: boolean): Promise<string> {
  const token = newInviteToken();
  const keep = replace ? 0 : APP_LINKS_KEPT - 1;
  const held = await tx<{ forgotten: boolean }>`
    select given_name = 'Removed' and family_name = 'person' as forgotten
    from registration_attendees where id = ${attendeeId} and chapter_id = ${chapterId}
    for update
  `;
  // Forget leaves this name on the registration. Nobody is there to hold a link.
  if (!held[0] || held[0].forgotten) throw new Error("This person was removed, so there is no app link for them.");
  if (replace) {
    // Messages from before stay closed to whoever gets the new link, until messages are turned on again.
    await tx`update attendee_inboxes set opened_at = null where attendee_id = ${attendeeId} and chapter_id = ${chapterId}`;
  } else {
    const own = await tx<{ attendee_id: string }>`
      select attendee_id from attendee_inboxes where attendee_id = ${attendeeId} and opened_at is not null
    `;
    if (own[0]) throw new Error(APP_IS_PRIVATE);
  }
  await tx`
    delete from attendee_app_links
    where attendee_id = ${attendeeId} and chapter_id = ${chapterId}
      and id not in (
        select id from attendee_app_links
        where attendee_id = ${attendeeId} and chapter_id = ${chapterId}
        order by created_at desc, id
        limit ${keep}
      )
  `;
  await tx`
    insert into attendee_app_links (id, chapter_id, attendee_id, token_hash)
    values (${nid()}, ${chapterId}, ${attendeeId}, ${hashInviteToken(token)})
  `;
  return `/a/${token}`;
}

export async function requireEvent(sql: Sql, chapterId: string, eventId: string) {
  const rows = await sql<{
    id: string;
    title: string;
    slug: string | null;
    published: boolean | null;
  }>`
    select e.id, e.title, i.slug, i.published
    from events e
    left join site_items i on i.id = e.public_item_id and i.chapter_id = e.chapter_id
    where e.id = ${eventId} and e.chapter_id = ${chapterId}
  `;
  if (!rows[0]) throw new Error("Event not found");
  return rows[0];
}
