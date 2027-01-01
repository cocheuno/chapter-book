/** Private messages between attendees, and the desk for reported conversations. */

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { NO_LINK, holdLink, issueAppLink, openLink, personKey, requireEvent, tokenField } from "./attendee-app-link";
import { cleanComment } from "./attendee-comment-rules";
import {
  MESSAGES_SHOWN_MAX,
  MESSAGE_MAX,
  messageProblem,
  writeProblem,
  type AppConversation,
  type AppMessage,
  type WriteState,
} from "./attendee-message-rules";
import { recordAudit } from "./audit";
import { nid } from "./ids";
import { assertAdmin, assertEditor, loadMember } from "./member";

const idField = z.string().min(1).max(64);
const withPerson = z.object({ token: tokenField, personId: idField });

/** An adult with a complete registration, at an event with messages on. */
async function openApp(token: string) {
  const opened = await openLink(token);
  if (!opened) throw new Error(NO_LINK);
  if (!opened.holder.messages_on) throw new Error("Messages are off right now.");
  if (!opened.holder.access.people) throw new Error("Messages open when your registration is complete.");
  return opened;
}

/** As above, for someone who turned messages on. Their link is known to no one else. */
async function openMessages(token: string) {
  const opened = await openApp(token);
  const rows = await opened.sql<{ attendee_id: string }>`
    select attendee_id from attendee_inboxes
    where attendee_id = ${opened.holder.attendee_id} and chapter_id = ${opened.chapterId} and opened_at is not null
  `;
  if (!rows[0]) throw new Error("Turn on messages first.");
  return opened;
}

/** The attendee behind an id from the people list, at the same event. */
async function findPerson(sql: Sql, chapterId: string, eventId: string, personId: string, me: string) {
  const rows = await sql<{ id: string; given_name: string; family_name: string }>`
    select a.id, a.given_name, a.family_name
    from registration_attendees a
    join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
    where a.chapter_id = ${chapterId} and r.event_id = ${eventId} and a.id <> ${me}
      and left(encode(sha256(convert_to(a.id, 'UTF8')), 'hex'), 16) = ${personId}
  `;
  const row = rows[0];
  if (!row) throw new Error("This person is not taking messages right now.");
  return { id: row.id, name: `${row.given_name} ${row.family_name}`.trim() };
}

async function readWriteState(sql: Sql, chapterId: string, me: string, them: string): Promise<WriteState> {
  const rows = await sql<{
    me_listed: boolean;
    me_stopped: boolean;
    them_open: boolean;
    them_listed: boolean;
    them_active: boolean;
    i_blocked: boolean;
    they_blocked: boolean;
    they_wrote: boolean;
    sent: number;
  }>`
    select
      coalesce((select listed from attendee_profiles where attendee_id = ${me}), false) as me_listed,
      exists (select 1 from attendee_inboxes where attendee_id = ${me} and stopped_at is not null) as me_stopped,
      exists (select 1 from attendee_inboxes where attendee_id = a.id and opened_at is not null) as them_open,
      coalesce((select listed from attendee_profiles where attendee_id = a.id), false) as them_listed,
      (a.cancelled_at is null and not a.is_minor and r.status in ('paid', 'free')) as them_active,
      exists (
        select 1 from attendee_message_blocks where attendee_id = ${me} and blocked_attendee_id = a.id
      ) as i_blocked,
      exists (
        select 1 from attendee_message_blocks where attendee_id = a.id and blocked_attendee_id = ${me}
      ) as they_blocked,
      exists (
        select 1 from attendee_messages where from_attendee_id = a.id and to_attendee_id = ${me}
      ) as they_wrote,
      (select count(*)::int from attendee_messages
         where from_attendee_id = ${me} and to_attendee_id = a.id) as sent
    from registration_attendees a
    join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
    where a.id = ${them} and a.chapter_id = ${chapterId}
  `;
  const row = rows[0];
  return {
    me: { listed: row?.me_listed ?? false, stopped: row?.me_stopped ?? false },
    them: { open: row?.them_open ?? false, listed: row?.them_listed ?? false, active: row?.them_active ?? false },
    iBlocked: row?.i_blocked ?? false,
    theyBlocked: row?.they_blocked ?? false,
    theyWrote: row?.they_wrote ?? false,
    sent: row?.sent ?? 0,
  };
}

/**
 * Makes the app this attendee's alone: every link made so far stops working, and the registration page
 * can make no more. Whoever registered them may have seen the earlier links.
 */
export const turnOnMessages = createServerFn({ method: "POST" })
  .validator(z.object({ token: tokenField }).parse)
  .handler(async ({ data }) => {
    const { chapterId, holder } = await openApp(data.token);
    return withTransaction(async (tx) => {
      await holdLink(tx, chapterId, holder.attendee_id, data.token);
      const open = await tx<{ attendee_id: string }>`
        select attendee_id from attendee_inboxes where attendee_id = ${holder.attendee_id} and opened_at is not null
      `;
      if (open[0]) return { path: `/a/${data.token}` };
      const path = await issueAppLink(tx, chapterId, holder.attendee_id, true);
      await tx`
        insert into attendee_inboxes (attendee_id, chapter_id, opened_at)
        values (${holder.attendee_id}, ${chapterId}, now())
        on conflict (attendee_id) do update set opened_at = excluded.opened_at
      `;
      return { path };
    });
  });

/** Everyone I have messages with, the latest first. */
export const listConversations = createServerFn({ method: "POST" })
  .validator(z.object({ token: tokenField }).parse)
  .handler(async ({ data }): Promise<AppConversation[]> => {
    const { sql, chapterId, holder } = await openMessages(data.token);
    const me = holder.attendee_id;
    const rows = await sql<{
      other: string;
      given_name: string;
      family_name: string;
      last: string;
      last_mine: boolean;
      at: string;
      unread: number;
      blocked: boolean;
    }>`
      with mine as (
        select m.id, m.body, m.created_at, m.read_at, m.from_attendee_id = ${me} as sent,
               case when m.from_attendee_id = ${me} then m.to_attendee_id else m.from_attendee_id end as other
        from attendee_messages m
        join attendee_inboxes b on b.attendee_id = ${me} and m.created_at >= b.opened_at
        where m.chapter_id = ${chapterId} and m.event_id = ${holder.event_id}
          and (m.from_attendee_id = ${me} or m.to_attendee_id = ${me})
      ), latest as (
        select distinct on (other) other, body, sent, created_at from mine order by other, created_at desc, id desc
      )
      select l.other, a.given_name, a.family_name, left(l.body, 120) as last, l.sent as last_mine,
             to_char(l.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
             (select count(*)::int from mine x where x.other = l.other and not x.sent and x.read_at is null) as unread,
             exists (
               select 1 from attendee_message_blocks k where k.attendee_id = ${me} and k.blocked_attendee_id = l.other
             ) as blocked
      from latest l
      join registration_attendees a on a.id = l.other and a.chapter_id = ${chapterId}
      order by l.created_at desc, l.other
    `;
    return rows.map((row) => ({
      id: personKey(row.other),
      name: `${row.given_name} ${row.family_name}`.trim(),
      last: row.last,
      lastMine: row.last_mine,
      at: row.at,
      unread: row.blocked ? 0 : row.unread,
      blocked: row.blocked,
    }));
  });

/** The newest messages with one person, oldest first. Opening them marks them read. */
export const readConversation = createServerFn({ method: "POST" })
  .validator(withPerson.extend({ limit: z.number().int().min(1).max(MESSAGES_SHOWN_MAX) }).parse)
  .handler(async ({ data }) => {
    const { sql, chapterId, holder } = await openMessages(data.token);
    const me = holder.attendee_id;
    const them = await findPerson(sql, chapterId, holder.event_id, data.personId, me);
    const rows = await sql<{ id: string; mine: boolean; body: string; at: string }>`
      select m.id, m.from_attendee_id = ${me} as mine, m.body,
             to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
      from attendee_messages m
      join attendee_inboxes b on b.attendee_id = ${me} and m.created_at >= b.opened_at
      where m.chapter_id = ${chapterId}
        and ((m.from_attendee_id = ${me} and m.to_attendee_id = ${them.id})
          or (m.from_attendee_id = ${them.id} and m.to_attendee_id = ${me}))
      order by m.created_at desc, m.id desc
      limit ${data.limit + 1}
    `;
    const shown = rows.slice(0, data.limit);
    const unread = shown.filter((row) => !row.mine).map((row) => row.id);
    if (unread.length > 0) {
      await sql`
        update attendee_messages set read_at = now()
        where id = any(${unread}::text[]) and to_attendee_id = ${me} and read_at is null
      `;
    }
    const reports = await sql<{ id: string }>`
      select id from attendee_message_reports
      where attendee_id = ${me} and about_attendee_id = ${them.id} and closed_at is null
    `;
    const state = await readWriteState(sql, chapterId, me, them.id);
    return {
      name: them.name,
      messages: shown.reverse().map((row): AppMessage => ({ id: row.id, mine: row.mine, body: row.body, at: row.at })),
      more: rows.length > data.limit && data.limit < MESSAGES_SHOWN_MAX,
      problem: writeProblem(state),
      blocked: state.iBlocked,
      reported: reports.length > 0,
    };
  });

export type Conversation = Awaited<ReturnType<typeof readConversation>>;

export const sendMessage = createServerFn({ method: "POST" })
  .validator(withPerson.extend({ body: z.string().max(MESSAGE_MAX * 2) }).parse)
  .handler(async ({ data }) => {
    const { sql, chapterId, holder } = await openMessages(data.token);
    const me = holder.attendee_id;
    const them = await findPerson(sql, chapterId, holder.event_id, data.personId, me);
    const body = cleanComment(data.body);
    return withTransaction(async (tx) => {
      // Both people, always in the same order, so that two who write to each other do not wait forever.
      // Forget and a transfer hold the same rows, so no message arrives after them.
      await tx`
        select id from registration_attendees
        where id = any(${[me, them.id]}::text[]) and chapter_id = ${chapterId}
        order by id
        for update
      `;
      await holdLink(tx, chapterId, me, data.token);
      const state = await readWriteState(tx, chapterId, me, them.id);
      const used = await tx<{ last_hour: number; new_people: number }>`
        select
          (select count(*)::int from attendee_messages
             where from_attendee_id = ${me} and created_at > now() - interval '1 hour') as last_hour,
          (select count(*)::int from (
             select to_attendee_id from attendee_messages where from_attendee_id = ${me}
             group by to_attendee_id having min(created_at) > now() - interval '1 hour'
           ) fresh) as new_people
      `;
      const problem =
        writeProblem(state) ??
        messageProblem(body, {
          lastHour: used[0]?.last_hour ?? 0,
          newPeople: used[0]?.new_people ?? 0,
          firstToThem: state.sent === 0 && !state.theyWrote,
        });
      if (problem) throw new Error(problem);
      await tx`
        insert into attendee_messages (id, chapter_id, event_id, from_attendee_id, to_attendee_id, body)
        values (${nid()}, ${chapterId}, ${holder.event_id}, ${me}, ${them.id}, ${body})
      `;
      return { ok: true };
    });
  });

export const setBlocked = createServerFn({ method: "POST" })
  .validator(withPerson.extend({ blocked: z.boolean() }).parse)
  .handler(async ({ data }) => {
    const { sql, chapterId, holder } = await openMessages(data.token);
    const them = await findPerson(sql, chapterId, holder.event_id, data.personId, holder.attendee_id);
    if (data.blocked) {
      await sql`
        insert into attendee_message_blocks (attendee_id, blocked_attendee_id, chapter_id)
        values (${holder.attendee_id}, ${them.id}, ${chapterId})
        on conflict (attendee_id, blocked_attendee_id) do nothing
      `;
    } else {
      await sql`
        delete from attendee_message_blocks
        where attendee_id = ${holder.attendee_id} and blocked_attendee_id = ${them.id} and chapter_id = ${chapterId}
      `;
    }
    return { ok: true };
  });

/** Lets staff read what these two have written so far. Later messages stay private. */
export const reportConversation = createServerFn({ method: "POST" })
  .validator(withPerson.parse)
  .handler(async ({ data }) => {
    const { sql, chapterId, holder } = await openMessages(data.token);
    const me = holder.attendee_id;
    const them = await findPerson(sql, chapterId, holder.event_id, data.personId, me);
    await sql`
      insert into attendee_message_reports (id, chapter_id, event_id, attendee_id, about_attendee_id, from_at)
      select ${nid()}, ${chapterId}, ${holder.event_id}, ${me}, ${them.id}, b.opened_at
      from attendee_inboxes b
      where b.attendee_id = ${me} and b.opened_at is not null
        and exists (
          select 1 from attendee_messages m
          where m.from_attendee_id = ${them.id} and m.to_attendee_id = ${me} and m.created_at >= b.opened_at
        )
      on conflict do nothing
    `;
    return { ok: true };
  });

export const setAppMessages = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: idField, on: z.boolean() }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertAdmin(m.role);
    return withTransaction(async (tx) => {
      await requireEvent(tx, m.chapterId, data.eventId);
      await tx`
        insert into attendee_apps (event_id, chapter_id, messages_on, updated_at, updated_by)
        values (${data.eventId}, ${m.chapterId}, ${data.on}, now(), ${m.userId})
        on conflict (event_id) do update set
          messages_on = excluded.messages_on,
          updated_at = now(),
          updated_by = excluded.updated_by
      `;
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: data.on ? "attendee_messages_on" : "attendee_messages_off",
        entity: "event",
        entityId: data.eventId,
        detail: {},
      });
      return { ok: true };
    });
  });

/** Open reports, without the messages, and the people whose messages staff stopped. */
export const listMessageReports = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((eventId: string) => idField.parse(eventId))
  .handler(async ({ context, data: eventId }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await requireEvent(sql, m.chapterId, eventId);
    const reports = await sql<{ id: string; by_name: string; about_id: string; about_name: string; at: string }>`
      select r.id, trim(a.given_name || ' ' || a.family_name) as by_name, b.id as about_id,
             trim(b.given_name || ' ' || b.family_name) as about_name,
             to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
      from attendee_message_reports r
      join registration_attendees a on a.id = r.attendee_id and a.chapter_id = r.chapter_id
      join registration_attendees b on b.id = r.about_attendee_id and b.chapter_id = r.chapter_id
      where r.chapter_id = ${m.chapterId} and r.event_id = ${eventId} and r.closed_at is null
      order by r.created_at, r.id
    `;
    const stopped = await sql<{ id: string; name: string }>`
      select a.id, trim(a.given_name || ' ' || a.family_name) as name
      from attendee_inboxes b
      join registration_attendees a on a.id = b.attendee_id and a.chapter_id = b.chapter_id
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      where b.chapter_id = ${m.chapterId} and r.event_id = ${eventId} and b.stopped_at is not null
      order by a.family_name, a.given_name, a.id
    `;
    return {
      reports: reports.map((row) => ({
        id: row.id,
        by: row.by_name,
        aboutId: row.about_id,
        about: row.about_name,
        at: row.at,
      })),
      stopped,
    };
  });

/** The reported messages. The activity log records who read them. */
export const readReportedMessages = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: idField, reportId: idField }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const messages = await tx<{ id: string; name: string; body: string; at: string }>`
        select x.id, trim(a.given_name || ' ' || a.family_name) as name, x.body,
               to_char(x.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
        from attendee_message_reports r
        join attendee_messages x on x.chapter_id = r.chapter_id
          and ((x.from_attendee_id = r.attendee_id and x.to_attendee_id = r.about_attendee_id)
            or (x.from_attendee_id = r.about_attendee_id and x.to_attendee_id = r.attendee_id))
          and x.created_at between r.from_at and r.created_at
        join registration_attendees a on a.id = x.from_attendee_id and a.chapter_id = x.chapter_id
        where r.id = ${data.reportId} and r.event_id = ${data.eventId} and r.chapter_id = ${m.chapterId}
          and r.closed_at is null
        order by x.created_at, x.id
      `;
      if (messages.length === 0) throw new Error("That report is closed.");
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "attendee_messages_read",
        entity: "event",
        entityId: data.eventId,
        detail: {},
      });
      return messages;
    });
  });

/** After this, staff can no longer read those messages. */
export const closeMessageReport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: idField, reportId: idField }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const closed = await tx<{ id: string }>`
        update attendee_message_reports set closed_at = now()
        where id = ${data.reportId} and event_id = ${data.eventId} and chapter_id = ${m.chapterId}
          and closed_at is null
        returning id
      `;
      if (closed.length > 0) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "attendee_messages_report_closed",
          entity: "event",
          entityId: data.eventId,
          detail: {},
        });
      }
      return { ok: true };
    });
  });

/** Stops one attendee from sending, or lets them send again. They can still read. */
export const setMessagesStopped = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: idField, attendeeId: idField, stopped: z.boolean() }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const changed = await tx<{ attendee_id: string }>`
        update attendee_inboxes b set stopped_at = case when ${data.stopped}::boolean then now() end
        from registration_attendees a
        join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
        where b.attendee_id = ${data.attendeeId} and b.chapter_id = ${m.chapterId}
          and a.id = b.attendee_id and a.chapter_id = b.chapter_id and r.event_id = ${data.eventId}
        returning b.attendee_id
      `;
      if (!changed[0]) throw new Error("Attendee not found.");
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: data.stopped ? "attendee_messages_stopped" : "attendee_messages_allowed",
        entity: "registration_attendee",
        entityId: data.attendeeId,
        detail: { eventId: data.eventId },
      });
      return { ok: true };
    });
  });
