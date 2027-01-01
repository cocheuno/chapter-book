/** Comments and photos in the attendee app, and the desk that removes them. */

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { closedTicket, type ClosedTicket } from "@/lib/payments/registration-rules";
import { NO_LINK, holdLink, openLink, requireEvent, tokenField } from "./attendee-app-link";
import {
  COMMENTS_A_PAGE,
  COMMENT_MAX,
  DESK_COMMENTS_A_PAGE,
  PHOTOS_PER_COMMENT,
  PHOTO_MAX_BYTES,
  cleanComment,
  cleanJpeg,
  commentProblem,
  type AppComment,
} from "./attendee-comment-rules";
import { recordAudit } from "./audit";
import { nid } from "./ids";
import { assertAdmin, assertEditor, loadMember } from "./member";

const idField = z.string().min(1).max(64);

/** An adult with a complete registration, at an event with comments on. */
async function openComments(token: string) {
  const opened = await openLink(token);
  if (!opened) throw new Error(NO_LINK);
  if (!opened.holder.comments_on) throw new Error("Comments are off right now.");
  if (!opened.holder.access.people) throw new Error("Comments open when your registration is complete.");
  return opened;
}

type PhotoRow = { id: string; comment_id: string; width: number; height: number };

async function photosOf(sql: Sql, chapterId: string, commentIds: string[]): Promise<Map<string, AppComment["photos"]>> {
  const found = new Map<string, AppComment["photos"]>();
  if (commentIds.length === 0) return found;
  const rows = await sql<PhotoRow>`
    select id, comment_id, width, height
    from attendee_comment_photos
    where chapter_id = ${chapterId} and comment_id = any(${commentIds}::text[])
    order by sort_order, id
  `;
  for (const { comment_id, ...photo } of rows) {
    const list = found.get(comment_id) ?? [];
    list.push(photo);
    found.set(comment_id, list);
  }
  return found;
}

/** Newest first. `before` is the place of the last comment already shown, which may be deleted by now. */
export const listComments = createServerFn({ method: "POST" })
  .validator(
    z.object({
      token: tokenField,
      sessionId: idField.nullable(),
      before: z.object({ at: z.string().datetime(), id: idField }).nullable(),
    }).parse,
  )
  .handler(async ({ data }): Promise<{ comments: AppComment[]; more: boolean }> => {
    const { sql, chapterId, holder } = await openComments(data.token);
    const rows = await sql<{
      id: string;
      attendee_id: string;
      given_name: string;
      family_name: string;
      body: string;
      at: string;
      reported: boolean;
    }>`
      select c.id, c.attendee_id, a.given_name, a.family_name, c.body,
             to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
             exists (
               select 1 from attendee_comment_reports r
               where r.comment_id = c.id and r.attendee_id = ${holder.attendee_id}
             ) as reported
      from attendee_comments c
      join registration_attendees a on a.id = c.attendee_id and a.chapter_id = c.chapter_id
      where c.chapter_id = ${chapterId} and c.event_id = ${holder.event_id}
        and c.session_item_id is not distinct from ${data.sessionId}::text
        and (
          ${data.before?.at ?? null}::timestamptz is null
          or (date_trunc('milliseconds', c.created_at), c.id)
             < (${data.before?.at ?? null}::timestamptz, ${data.before?.id ?? null}::text)
        )
      order by date_trunc('milliseconds', c.created_at) desc, c.id desc
      limit ${COMMENTS_A_PAGE + 1}
    `;
    const page = rows.slice(0, COMMENTS_A_PAGE);
    const photos = await photosOf(
      sql,
      chapterId,
      page.map((row) => row.id),
    );
    return {
      comments: page.map((row) => ({
        id: row.id,
        name: `${row.given_name} ${row.family_name}`.trim(),
        me: row.attendee_id === holder.attendee_id,
        body: row.body,
        at: row.at,
        photos: photos.get(row.id) ?? [],
        reported: row.reported,
      })),
      more: rows.length > COMMENTS_A_PAGE,
    };
  });

export const postComment = createServerFn({ method: "POST" })
  .validator(
    z.object({
      token: tokenField,
      sessionId: idField.nullable(),
      body: z.string().max(COMMENT_MAX * 2),
      photos: z
        .array(
          z
            .string()
            .min(16)
            .max(Math.ceil(PHOTO_MAX_BYTES / 3) * 4),
        )
        .max(PHOTOS_PER_COMMENT),
    }).parse,
  )
  .handler(async ({ data }) => {
    const { chapterId, holder } = await openComments(data.token);
    const body = cleanComment(data.body);
    const photos = data.photos.map((photo) => cleanJpeg(new Uint8Array(Buffer.from(photo, "base64"))));
    return withTransaction(async (tx) => {
      // One post at a time for each attendee, so the limits hold.
      await holdLink(tx, chapterId, holder.attendee_id, data.token);
      if (data.sessionId) {
        const sessions = await tx<{ id: string }>`
          select i.id
          from site_items i
          join events e on e.public_item_id = i.conference_id and e.chapter_id = i.chapter_id
          where i.id = ${data.sessionId} and i.chapter_id = ${chapterId} and e.id = ${holder.event_id}
            and i.kind = 'article' and i.published
        `;
        if (!sessions[0]) throw new Error("That session is no longer on the schedule.");
      }
      const used = await tx<{ last_hour: number; person_photos: number; event_photos: number }>`
        select
          (select count(*)::int from attendee_comments
             where attendee_id = ${holder.attendee_id} and created_at > now() - interval '1 hour') as last_hour,
          (select count(*)::int from attendee_comment_photos p
             join attendee_comments c on c.id = p.comment_id
             where c.attendee_id = ${holder.attendee_id}) as person_photos,
          (select count(*)::int from attendee_comment_photos p
             join attendee_comments c on c.id = p.comment_id
             where c.event_id = ${holder.event_id}) as event_photos
      `;
      const problem = commentProblem(
        { body, photos: photos.length },
        {
          lastHour: used[0]?.last_hour ?? 0,
          personPhotos: used[0]?.person_photos ?? 0,
          eventPhotos: used[0]?.event_photos ?? 0,
        },
      );
      if (problem) throw new Error(problem);
      const id = nid();
      await tx`
        insert into attendee_comments (id, chapter_id, event_id, attendee_id, session_item_id, body)
        values (${id}, ${chapterId}, ${holder.event_id}, ${holder.attendee_id}, ${data.sessionId}, ${body})
      `;
      for (const [order, photo] of photos.entries()) {
        if (!photo) throw new Error("One of the photos could not be read. Please choose another.");
        await tx`
          insert into attendee_comment_photos (id, chapter_id, comment_id, sort_order, width, height, bytes)
          values (${nid()}, ${chapterId}, ${id}, ${order}, ${photo.width}, ${photo.height}, ${photo.bytes})
        `;
      }
      return { id };
    });
  });

/** An attendee's own comment. Its photos go with it. */
export const deleteMyComment = createServerFn({ method: "POST" })
  .validator(z.object({ token: tokenField, commentId: idField }).parse)
  .handler(async ({ data }) => {
    const { sql, chapterId, holder } = await openComments(data.token);
    await sql`
      delete from attendee_comments
      where id = ${data.commentId} and chapter_id = ${chapterId} and attendee_id = ${holder.attendee_id}
    `;
    return { ok: true };
  });

/** Tells staff about a comment. It stays up until they decide. */
export const reportComment = createServerFn({ method: "POST" })
  .validator(z.object({ token: tokenField, commentId: idField }).parse)
  .handler(async ({ data }) => {
    const { sql, chapterId, holder } = await openComments(data.token);
    await sql`
      insert into attendee_comment_reports (comment_id, attendee_id, chapter_id)
      select c.id, ${holder.attendee_id}, c.chapter_id
      from attendee_comments c
      where c.id = ${data.commentId} and c.chapter_id = ${chapterId} and c.event_id = ${holder.event_id}
        and c.attendee_id <> ${holder.attendee_id}
      on conflict (comment_id, attendee_id) do nothing
    `;
    return { ok: true };
  });

/** A photo for someone who may read the comments, or null. For the photo address under the private link. */
export async function readAppPhoto(token: string, photoId: string): Promise<Uint8Array | null> {
  const opened = await openLink(token);
  if (!opened || !opened.holder.comments_on || !opened.holder.access.people) return null;
  // As base64: the driver would send the bytes as hex, which is half as much again.
  const rows = await opened.sql<{ photo: string }>`
    select encode(p.bytes, 'base64') as photo
    from attendee_comment_photos p
    join attendee_comments c on c.id = p.comment_id and c.chapter_id = p.chapter_id
    where p.id = ${photoId} and p.chapter_id = ${opened.chapterId} and c.event_id = ${opened.holder.event_id}
  `;
  return rows[0] ? Buffer.from(rows[0].photo, "base64") : null;
}

export const setAppComments = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: idField, on: z.boolean() }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertAdmin(m.role);
    return withTransaction(async (tx) => {
      await requireEvent(tx, m.chapterId, data.eventId);
      await tx`
        insert into attendee_apps (event_id, chapter_id, comments_on, updated_at, updated_by)
        values (${data.eventId}, ${m.chapterId}, ${data.on}, now(), ${m.userId})
        on conflict (event_id) do update set
          comments_on = excluded.comments_on,
          updated_at = now(),
          updated_by = excluded.updated_by
      `;
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: data.on ? "attendee_comments_on" : "attendee_comments_off",
        entity: "event",
        entityId: data.eventId,
        detail: {},
      });
      return { ok: true };
    });
  });

export type DeskComment = {
  id: string;
  name: string;
  /** Set when the writer's ticket is refunded or cancelled, so they can no longer delete it themselves. */
  closedTicket: ClosedTicket | null;
  session: string | null;
  body: string;
  at: string;
  reports: number;
  photos: string[];
};

export type DeskComments = { comments: DeskComment[]; more: boolean; total: number; photos: number };

/** Reported comments first, then the newest. `search` looks in the writer's name and the comment. */
export const listDeskComments = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: idField,
      search: z.string().trim().max(200).default(""),
      limit: z.number().int().min(1).max(100_000).default(DESK_COMMENTS_A_PAGE),
    }).parse,
  )
  .handler(async ({ context, data }): Promise<DeskComments> => {
    const { eventId } = data;
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await requireEvent(sql, m.chapterId, eventId);
    const totals = await sql<{ total: number; photos: number }>`
      select count(*)::int as total,
             coalesce(sum((select count(*) from attendee_comment_photos p where p.comment_id = c.id)), 0)::int as photos
      from attendee_comments c
      where c.chapter_id = ${m.chapterId} and c.event_id = ${eventId}
    `;
    const rows = await sql<{
      id: string;
      given_name: string;
      family_name: string;
      session: string | null;
      body: string;
      at: string;
      reports: number;
      status: string;
      cancelled: boolean;
    }>`
      select c.id, a.given_name, a.family_name, i.title as session, c.body,
             r.status, a.cancelled_at is not null as cancelled,
             to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
             (select count(*)::int from attendee_comment_reports cr where cr.comment_id = c.id) as reports
      from attendee_comments c
      join registration_attendees a on a.id = c.attendee_id and a.chapter_id = c.chapter_id
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      left join site_items i on i.id = c.session_item_id and i.chapter_id = c.chapter_id
      where c.chapter_id = ${m.chapterId} and c.event_id = ${eventId}
        and position(lower(${data.search}) in lower(a.given_name || ' ' || a.family_name || ' ' || c.body)) > 0
      order by reports desc, c.created_at desc, c.id desc
      limit ${data.limit + 1}
    `;
    const page = rows.slice(0, data.limit);
    const photos = await photosOf(
      sql,
      m.chapterId,
      page.map((row) => row.id),
    );
    return {
      comments: page.map((row) => ({
        id: row.id,
        name: `${row.given_name} ${row.family_name}`.trim(),
        closedTicket: closedTicket(row),
        session: row.session,
        body: row.body,
        at: row.at,
        reports: row.reports,
        photos: (photos.get(row.id) ?? []).map((photo) => photo.id),
      })),
      more: rows.length > data.limit,
      total: totals[0]?.total ?? 0,
      photos: totals[0]?.photos ?? 0,
    };
  });

export const getDeskPhoto = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((photoId: string) => idField.parse(photoId))
  .handler(async ({ context, data: photoId }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    const rows = await sql<{ photo: string }>`
      select encode(bytes, 'base64') as photo from attendee_comment_photos where id = ${photoId} and chapter_id = ${m.chapterId}
    `;
    if (!rows[0]) throw new Error("That photo was removed.");
    return { src: `data:image/jpeg;base64,${rows[0].photo.replace(/\s/g, "")}` };
  });

/** The activity log says who removed a comment, not what it said. */
export const removeComment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: idField, commentId: idField }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const removed = await tx<{ id: string }>`
        delete from attendee_comments
        where id = ${data.commentId} and event_id = ${data.eventId} and chapter_id = ${m.chapterId}
        returning id
      `;
      if (removed.length > 0) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "attendee_comment_removed",
          entity: "event",
          entityId: data.eventId,
          detail: {},
        });
      }
      return { ok: true };
    });
  });
