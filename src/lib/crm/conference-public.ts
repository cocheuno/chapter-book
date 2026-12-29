/**
 * The Events desk is where a conference is filled in.
 * Those fields are copied onto the public website shelf. People in the book are not.
 */

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql, withTransaction } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { recordAudit } from "./audit";
import { changedFields } from "./audit-rules";
import { nid, slugify } from "./ids";
import { canWrite } from "./access";
import { assertEditor, loadMember } from "./member";
import { chooseConferenceItem } from "./conference-page";
import { CHAPTER_TIME_ZONE } from "./dates";
import { kindNeedsTitle, SESSION_KIND_KEYS, sessionKind, sessionKindLabel, sessionTimesProblem } from "./session-rules";
import { siteImageSrc } from "./site-image";
import { releaseUnusedImage } from "./site-image-release";

type ShelfItem = {
  id: string;
  title: string;
  kind: string;
  layout: string | null;
};

type Sql = Awaited<ReturnType<typeof getSql>>;

async function uniqueSlug(sql: Sql, chapterId: string, title: string, exceptId?: string) {
  const base = slugify(title);
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    const rows = await sql<{ id: string }>`
      select id from site_items
      where chapter_id = ${chapterId} and slug = ${candidate} and id <> ${exceptId ?? ""}
    `;
    if (!rows[0]) return candidate;
  }
  return `${base}-${nid().slice(0, 8)}`;
}

async function ownedImage(sql: Sql, chapterId: string, imageId: string | undefined): Promise<string | null> {
  const id = imageId?.trim() ?? "";
  if (!id) return null;
  if (!siteImageSrc(id)) throw new Error("That picture is not in this book.");
  const rows = await sql<{ id: string }>`
    select id from site_images where id = ${id} and chapter_id = ${chapterId}
  `;
  if (!rows[0]) throw new Error("That picture is not in this book.");
  return rows[0].id;
}

async function requireConference(sql: Sql, chapterId: string, eventId: string) {
  const rows = await sql<{
    id: string;
    title: string;
    type_key: string;
    starts_at: string | null;
    timezone: string;
    venue_detail: string | null;
    public_item_id: string | null;
    venue_name: string | null;
  }>`
    select e.id, e.title, e.type_key, e.starts_at, e.timezone, e.venue_detail, e.public_item_id, o.name as venue_name
    from events e
    left join organizations o on o.id = e.venue_organization_id
    where e.id = ${eventId} and e.chapter_id = ${chapterId}
  `;
  const event = rows[0];
  if (!event) throw new Error("Event not found");
  if (event.type_key !== "conference") throw new Error("Sessions and the public page are for a conference.");
  return event;
}

async function ensurePublicItem(sql: Sql, chapterId: string, eventId: string) {
  const event = await requireConference(sql, chapterId, eventId);
  const shelf = await sql<ShelfItem>`
    select id, title, kind, layout from site_items where chapter_id = ${chapterId}
  `;
  let itemId = chooseConferenceItem(shelf, event.title, event.public_item_id);
  if (!itemId) {
    itemId = nid();
    const where = [event.venue_name, event.venue_detail].filter(Boolean).join(", ");
    const slug = await uniqueSlug(sql, chapterId, event.title);
    await sql`
      insert into site_items (
        id, chapter_id, kind, title, summary, location, when_label, featured, published, sort_order, slug, layout
      ) values (
        ${itemId}, ${chapterId}, ${"event"}, ${event.title}, ${null}, ${where || null}, ${null},
        ${false}, ${false}, ${0}, ${slug}, ${"conference"}
      )
    `;
  }
  if (event.public_item_id !== itemId) {
    await sql`update events set public_item_id = ${itemId} where id = ${event.id} and chapter_id = ${chapterId}`;
  }
  return itemId;
}

async function backfillSpeakers(sql: Sql, eventId: string) {
  const sessions = await sql<{
    id: string;
    public_speaker: string | null;
    body: string | null;
    image_id: string | null;
    speaker_id: string | null;
  }>`
    select id, public_speaker, body, image_id, speaker_id
    from event_sessions where event_id = ${eventId}
  `;
  const existing = await sql<{ id: string; name: string }>`
    select id, name from event_speakers where event_id = ${eventId}
  `;
  for (const session of sessions) {
    const typed = session.public_speaker?.trim();
    if (!typed || session.speaker_id) continue;
    const comma = typed.indexOf(",");
    const name = (comma < 0 ? typed : typed.slice(0, comma)).trim();
    const role = comma < 0 ? null : typed.slice(comma + 1).trim() || null;
    if (!name) continue;
    let speaker = existing.find((row) => row.name.trim().toLowerCase() === name.toLowerCase());
    if (!speaker) {
      const id = nid();
      const max = await sql<{ n: number }>`
        select coalesce(max(sort_order), 0)::int as n from event_speakers where event_id = ${eventId}
      `;
      await sql`
        insert into event_speakers (id, event_id, name, role, body, image_id, sort_order)
        values (${id}, ${eventId}, ${name}, ${role}, ${session.body}, ${session.image_id}, ${(max[0]?.n ?? 0) + 1})
      `;
      speaker = { id, name };
      existing.push(speaker);
    }
    await sql`update event_sessions set speaker_id = ${speaker.id} where id = ${session.id}`;
  }
}

const sessionShape = z.object({
  eventId: z.string(),
  sessionId: z.string(),
  title: z.string().min(1),
  room: z.string().optional(),
  whenLabel: z.string().optional(),
  track: z.string().optional(),
  speaker: z.string().optional(),
  summary: z.string().optional(),
  body: z.string().optional(),
  articleUrl: z.string().optional(),
  imageId: z.string().optional(),
  featured: z.boolean().optional(),
  speakerId: z.string().optional(),
  startsAt: z.string().optional(),
  endsAt: z.string().optional(),
  kind: z.enum(SESSION_KIND_KEYS).optional(),
});

function isoOrBlank(value: Date | string | null | undefined): string {
  return value ? new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z") : "";
}

async function writeTalk(
  sql: Sql,
  chapterId: string,
  conferenceId: string,
  sessionId: string,
  data: z.infer<typeof sessionShape>,
  imageId: string | null,
) {
  const existing = await sql<{ site_item_id: string | null }>`
    select site_item_id from event_sessions where id = ${sessionId} and event_id = ${data.eventId}
  `;
  let talkId = existing[0]?.site_item_id ?? null;
  if (talkId) {
    const shared = await sql<{ id: string }>`
      select id from event_sessions
      where site_item_id = ${talkId} and event_id = ${data.eventId} and id <> ${sessionId}
    `;
    if (shared[0]) talkId = null;
  }
  const title = data.title.trim();
  const speaker = data.speaker?.trim() || null;
  const summary = data.summary?.trim() || null;
  const body = data.body?.trim() || null;
  const whenLabel = data.whenLabel?.trim() || null;
  const track = data.track?.trim() || null;
  const articleUrl = data.articleUrl?.trim() || null;
  const featured = data.featured ?? false;
  if (talkId) {
    await sql`
      update site_items set
        title = ${title},
        subtitle = ${speaker},
        summary = ${summary},
        body = ${body},
        when_label = ${whenLabel},
        audience = ${track},
        url = ${articleUrl},
        image_id = ${imageId},
        featured = ${featured},
        published = ${true},
        conference_id = ${conferenceId},
        kind = ${"article"}
      where id = ${talkId} and chapter_id = ${chapterId}
    `;
  } else {
    talkId = nid();
    const slug = await uniqueSlug(sql, chapterId, title);
    await sql`
      insert into site_items (
        id, chapter_id, kind, title, subtitle, summary, url, when_label, audience, featured, published,
        sort_order, slug, body, layout, conference_id, image_id, on_shelf
      ) values (
        ${talkId}, ${chapterId}, ${"article"}, ${title}, ${speaker}, ${summary}, ${articleUrl}, ${whenLabel},
        ${track}, ${featured}, ${true}, ${10}, ${slug}, ${body}, ${"page"}, ${conferenceId}, ${imageId}, ${false}
      )
    `;
  }
  await sql`
    update event_sessions set
      title = ${title},
      room = ${data.room?.trim() || null},
      when_label = ${whenLabel},
      track = ${track},
      public_speaker = ${speaker},
      summary = ${summary},
      body = ${body},
      article_url = ${articleUrl},
      image_id = ${imageId},
      featured = ${featured},
      site_item_id = ${talkId}
    where id = ${sessionId} and event_id = ${data.eventId}
  `;
}

async function readConferenceDesk(
  sql: Sql,
  m: Awaited<ReturnType<typeof loadMember>>,
  eventId: string,
) {
    const event = await requireConference(sql, m.chapterId, eventId);
    let itemId: string | null;
    if (canWrite(m.role)) {
      itemId = await ensurePublicItem(sql, m.chapterId, eventId);
    } else {
      const shelf = await sql<ShelfItem>`
        select id, title, kind, layout from site_items where chapter_id = ${m.chapterId}
      `;
      itemId = chooseConferenceItem(shelf, event.title, event.public_item_id);
    }
    const pages = itemId
      ? await sql<{
          id: string;
          title: string;
          subtitle: string | null;
          summary: string | null;
          when_label: string | null;
          location: string | null;
          url: string | null;
          body: string | null;
          image_id: string | null;
          slug: string | null;
        }>`
          select id, title, subtitle, summary, when_label, location, url, body,
            case when exists (
              select 1 from site_images x
              where x.id = site_items.image_id and x.chapter_id = ${m.chapterId}
            ) then image_id end as image_id,
            slug
          from site_items where id = ${itemId} and chapter_id = ${m.chapterId}
        `
      : [];
    const page = pages[0] ?? null;
    if (!page && canWrite(m.role)) throw new Error("The public page could not be opened.");
    if (canWrite(m.role)) await backfillSpeakers(sql, eventId);
    const sessions = await sql<{
      id: string;
      title: string;
      room: string | null;
      when_label: string | null;
      track: string | null;
      public_speaker: string | null;
      summary: string | null;
      body: string | null;
      article_url: string | null;
      image_id: string | null;
      photo_missing: boolean;
      featured: boolean;
      speaker_id: string | null;
      starts_at: string | null;
      ends_at: string | null;
      kind_key: string | null;
    }>`
      select s.id, s.title, s.room, s.when_label, s.track, s.public_speaker, s.summary, s.body, s.article_url,
        case when exists (
          select 1 from site_images x
          where x.id = s.image_id and x.chapter_id = ${m.chapterId}
        ) then s.image_id end as image_id,
        (
          s.image_id is not null and s.image_id <> ''
          and not exists (
            select 1 from site_images x
            where x.id = s.image_id and x.chapter_id = ${m.chapterId}
          )
        ) as photo_missing,
        s.featured, s.speaker_id,
        to_char(s.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as starts_at,
        to_char(s.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as ends_at,
        s.kind_key
      from event_sessions s where s.event_id = ${eventId}
      order by s.starts_at nulls last, case when s.starts_at is null then s.sort_order end, s.title
    `;
    const speakers = await sql<{
      id: string;
      name: string;
      role: string | null;
      body: string | null;
      image_id: string | null;
      photo_missing: boolean;
    }>`
      select sp.id, sp.name, sp.role, sp.body,
        case when exists (
          select 1 from site_images x
          where x.id = sp.image_id and x.chapter_id = ${m.chapterId}
        ) then sp.image_id end as image_id,
        (
          sp.image_id is not null and sp.image_id <> ''
          and not exists (
            select 1 from site_images x
            where x.id = sp.image_id and x.chapter_id = ${m.chapterId}
          )
        ) as photo_missing
      from event_speakers sp where sp.event_id = ${eventId}
      order by sp.sort_order, sp.name
    `;
    const zones = await sql<{ timezone: string | null }>`
      select timezone from events where id = ${eventId} and chapter_id = ${m.chapterId}
    `;
    const timeZone = zones[0]?.timezone?.trim() || CHAPTER_TIME_ZONE;
    return {
      page,
      sessions: sessions.map(({ photo_missing, ...session }) => ({
        ...session,
        photoMissing: photo_missing === true,
      })),
      speakers: speakers.map(({ photo_missing, ...speaker }) => ({
        ...speaker,
        photoMissing: photo_missing === true,
      })),
      timeZone,
    };
}

export const getConferenceDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((eventId: string) => eventId)
  .handler(async ({ context, data: eventId }) => {
    const m = await loadMember(context.userId);
    if (!canWrite(m.role)) {
      const sql = await getSql();
      return readConferenceDesk(sql, m, eventId);
    }
    return withTransaction(async (tx) => readConferenceDesk(tx, m, eventId));
  });

export const saveConferenceCopy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string(),
      title: z.string().min(1),
      headline: z.string().optional(),
      summary: z.string().optional(),
      registerUrl: z.string().optional(),
      body: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const itemId = await ensurePublicItem(tx, m.chapterId, data.eventId);
      const before = await tx<{
        title: string;
        subtitle: string | null;
        summary: string | null;
        url: string | null;
        body: string | null;
        layout: string | null;
        published: boolean;
      }>`
        select title, subtitle, summary, url, body, layout, published
        from site_items where id = ${itemId} and chapter_id = ${m.chapterId}
      `;
      const next = {
        title: data.title.trim(),
        subtitle: data.headline?.trim() || null,
        summary: data.summary?.trim() || null,
        url: data.registerUrl?.trim() || null,
        body: data.body?.trim() || null,
        layout: "conference",
        published: true,
      };
      await tx`
        update site_items set
          title = ${next.title},
          subtitle = ${next.subtitle},
          summary = ${next.summary},
          url = ${next.url},
          body = ${next.body},
          layout = ${next.layout},
          published = ${next.published}
        where id = ${itemId} and chapter_id = ${m.chapterId}
      `;
      if (changedFields(before[0] ?? {}, next, ["title", "subtitle", "summary", "url", "body", "layout", "published"]).length) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "conference_copy_saved",
          entity: "event",
          entityId: data.eventId,
          detail: { what: "copy", name: next.title },
        });
      }
      return { ok: true };
    });
  });

export const saveConferenceVenue = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string(),
      whenLabel: z.string().optional(),
      location: z.string().optional(),
      imageId: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const itemId = await ensurePublicItem(tx, m.chapterId, data.eventId);
      const imageId = await ownedImage(tx, m.chapterId, data.imageId);
      const previous = await tx<{ title: string; when_label: string | null; location: string | null; image_id: string | null }>`
        select title, when_label, location, image_id from site_items where id = ${itemId} and chapter_id = ${m.chapterId}
      `;
      const nextVenue = {
        when_label: data.whenLabel?.trim() || null,
        location: data.location?.trim() || null,
        image_id: imageId,
      };
      await tx`
        update site_items set
          when_label = ${nextVenue.when_label},
          location = ${nextVenue.location},
          image_id = ${nextVenue.image_id}
        where id = ${itemId} and chapter_id = ${m.chapterId}
      `;
      if (changedFields(previous[0] ?? {}, nextVenue, ["when_label", "location", "image_id"]).length) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "conference_venue_saved",
          entity: "event",
          entityId: data.eventId,
          detail: { what: "venue", name: previous[0]?.title ?? "" },
        });
      }
      const old = previous[0]?.image_id ?? null;
      if (old && old !== imageId) await releaseUnusedImage(tx, m.chapterId, old);
      return { ok: true };
    });
  });

const speakerShape = z.object({
  eventId: z.string(),
  speakerId: z.string(),
  name: z.string().min(1),
  role: z.string().optional(),
  body: z.string().optional(),
  imageId: z.string().optional(),
});

export const addConferenceSpeaker = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string(), name: z.string().min(1) }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      await requireConference(tx, m.chapterId, data.eventId);
      const max = await tx<{ n: number }>`
        select coalesce(max(sort_order), 0)::int as n from event_speakers where event_id = ${data.eventId}
      `;
      const id = nid();
      const name = data.name.trim();
      await tx`
        insert into event_speakers (id, event_id, name, sort_order)
        values (${id}, ${data.eventId}, ${name}, ${(max[0]?.n ?? 0) + 1})
      `;
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "conference_speaker_added",
        entity: "event",
        entityId: data.eventId,
        detail: { what: "speaker", name },
      });
      return { id };
    });
  });

export const saveConferenceSpeaker = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(speakerShape.parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      await requireConference(tx, m.chapterId, data.eventId);
      const owns = await tx<{ id: string }>`
        select id from event_speakers where id = ${data.speakerId} and event_id = ${data.eventId}
      `;
      if (!owns[0]) throw new Error("That speaker is not on this conference.");
      const imageId = await ownedImage(tx, m.chapterId, data.imageId);
      const name = data.name.trim();
      const role = data.role?.trim() || null;
      const body = data.body?.trim() || null;
      const previous = await tx<{ name: string; role: string | null; body: string | null; image_id: string | null }>`
        select name, role, body, image_id from event_speakers where id = ${data.speakerId} and event_id = ${data.eventId}
      `;
      const nextSpeaker = { name, role, body, image_id: imageId };
      await tx`
        update event_speakers set
          name = ${name},
          role = ${role},
          body = ${body},
          image_id = ${imageId}
        where id = ${data.speakerId} and event_id = ${data.eventId}
      `;
      const spoken = role ? `${name}, ${role}` : name;
      await tx`
        update event_sessions set
          public_speaker = ${spoken},
          body = ${body},
          image_id = ${imageId}
        where speaker_id = ${data.speakerId} and event_id = ${data.eventId}
      `;
      await tx`
        update site_items set
          subtitle = ${spoken},
          body = ${body},
          image_id = ${imageId}
        where chapter_id = ${m.chapterId}
          and id in (
            select site_item_id from event_sessions
            where speaker_id = ${data.speakerId} and event_id = ${data.eventId} and site_item_id is not null
          )
      `;
      const old = previous[0]?.image_id ?? null;
      if (old && old !== imageId) await releaseUnusedImage(tx, m.chapterId, old);
      if (changedFields(previous[0] ?? {}, nextSpeaker, ["name", "role", "body", "image_id"]).length) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "conference_speaker_saved",
          entity: "event",
          entityId: data.eventId,
          detail: { what: "speaker", name },
        });
      }
      return { ok: true };
    });
  });

export const removeConferenceSpeaker = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string(), speakerId: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      await requireConference(tx, m.chapterId, data.eventId);
      await tx`
        update event_sessions set speaker_id = null
        where speaker_id = ${data.speakerId} and event_id = ${data.eventId}
      `;
      const removed = await tx<{ name: string }>`
        delete from event_speakers where id = ${data.speakerId} and event_id = ${data.eventId}
        returning name
      `;
      if (removed[0]) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "conference_speaker_removed",
          entity: "event",
          entityId: data.eventId,
          detail: { what: "speaker", name: removed[0].name },
        });
      }
      return { ok: true };
    });
  });

export const saveConferenceSession = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(sessionShape.parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const conferenceId = await ensurePublicItem(tx, m.chapterId, data.eventId);
      let imageId = await ownedImage(tx, m.chapterId, data.imageId);
      let speakerName: string | null = data.speaker?.trim() || null;
      let speakerBody: string | null = data.body?.trim() || null;
      let speakerId: string | null = null;
      if (data.speakerId?.trim()) {
        const people = await tx<{ id: string; name: string; role: string | null; body: string | null; image_id: string | null }>`
          select id, name, role, body, image_id from event_speakers
          where id = ${data.speakerId.trim()} and event_id = ${data.eventId}
        `;
        const person = people[0];
        if (!person) throw new Error("That speaker is not on this conference.");
        speakerId = person.id;
        speakerName = person.role ? `${person.name}, ${person.role}` : person.name;
        speakerBody = person.body;
        imageId = person.image_id;
      }
      const previousRows = await tx<{
        title: string;
        room: string | null;
        when_label: string | null;
        track: string | null;
        public_speaker: string | null;
        summary: string | null;
        body: string | null;
        article_url: string | null;
        image_id: string | null;
        featured: boolean;
        speaker_id: string | null;
        starts_at: Date | string | null;
        ends_at: Date | string | null;
        kind_key: string | null;
      }>`
        select title, room, when_label, track, public_speaker, summary, body, article_url,
               image_id, featured, speaker_id, starts_at, ends_at, kind_key
        from event_sessions where id = ${data.sessionId} and event_id = ${data.eventId}
      `;
      const previous = previousRows[0];
      const kind = data.kind ?? previous?.kind_key ?? null;
      // Only a talk can be a keynote.
      const featured = sessionKind(kind) === "talk" && (data.featured ?? false);
      const prevStarts = isoOrBlank(previous?.starts_at);
      const prevEnds = isoOrBlank(previous?.ends_at);
      const nextStarts = data.startsAt === undefined ? prevStarts : data.startsAt.trim();
      const nextEnds = data.endsAt === undefined ? prevEnds : data.endsAt.trim();
      const problem = sessionTimesProblem(nextStarts, nextEnds);
      if (problem) throw new Error(problem);
      await writeTalk(
        tx,
        m.chapterId,
        conferenceId,
        data.sessionId,
        { ...data, featured, speaker: speakerName ?? undefined, body: speakerBody ?? undefined, speakerId: speakerId ?? undefined },
        imageId,
      );
      await tx`
        update event_sessions set
          speaker_id = ${speakerId},
          starts_at = ${nextStarts || null}::timestamptz,
          ends_at = ${nextEnds || null}::timestamptz,
          kind_key = ${kind}
        where id = ${data.sessionId} and event_id = ${data.eventId}
      `;
      const old = previous?.image_id ?? null;
      if (old && old !== imageId) await releaseUnusedImage(tx, m.chapterId, old);
      if (previous) {
        const next = {
          title: data.title.trim(),
          room: data.room?.trim() || null,
          when_label: data.whenLabel?.trim() || null,
          track: data.track?.trim() || null,
          public_speaker: speakerName,
          summary: data.summary?.trim() || null,
          body: speakerBody?.trim() || null,
          article_url: data.articleUrl?.trim() || null,
          image_id: imageId,
          featured,
          speaker_id: speakerId,
        };
        const changed = changedFields(previous, next, [
          "title",
          "room",
          "when_label",
          "track",
          "public_speaker",
          "summary",
          "body",
          "article_url",
          "image_id",
          "featured",
          "speaker_id",
        ]);
        if (prevStarts !== isoOrBlank(nextStarts)) changed.push("starts_at");
        if (prevEnds !== isoOrBlank(nextEnds)) changed.push("ends_at");
        if (sessionKind(previous.kind_key) !== sessionKind(kind)) changed.push("kind_key");
        if (changed.length) {
          await recordAudit(tx, {
            chapterId: m.chapterId,
            actor: m.userId,
            action: "conference_session_saved",
            entity: "event",
            entityId: data.eventId,
            detail: { what: "session", name: next.title },
          });
        }
      }
      return { ok: true };
    });
  });

export const addConferenceSession = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string(),
      title: z.string().optional(),
      kind: z.enum(SESSION_KIND_KEYS).optional(),
      startsAt: z.string().optional(),
      endsAt: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    const kind = data.kind ?? "talk";
    const title = data.title?.trim() || (kindNeedsTitle(kind) ? "" : sessionKindLabel(kind));
    if (!title) throw new Error(kind === "talk" ? "Give the talk a title." : "Give the session a title.");
    const startsAt = data.startsAt?.trim() ?? "";
    const endsAt = data.endsAt?.trim() ?? "";
    const problem = sessionTimesProblem(startsAt, endsAt);
    if (problem) throw new Error(problem);
    return withTransaction(async (tx) => {
      await requireConference(tx, m.chapterId, data.eventId);
      const conferenceId = await ensurePublicItem(tx, m.chapterId, data.eventId);
      const max = await tx<{ n: number }>`
        select coalesce(max(sort_order), 0)::int as n from event_sessions where event_id = ${data.eventId}
      `;
      const sessionId = nid();
      await tx`
        insert into event_sessions (id, event_id, title, sort_order, starts_at, ends_at, kind_key)
        values (
          ${sessionId}, ${data.eventId}, ${title}, ${(max[0]?.n ?? 0) + 1},
          ${startsAt || null}::timestamptz, ${endsAt || null}::timestamptz, ${kind}
        )
      `;
      await writeTalk(
        tx,
        m.chapterId,
        conferenceId,
        sessionId,
        {
          eventId: data.eventId,
          sessionId,
          title,
        },
        null,
      );
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "conference_session_added",
        entity: "event",
        entityId: data.eventId,
        detail: { what: "session", name: title },
      });
      return { id: sessionId };
    });
  });

export const removeConferenceSession = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string(), sessionId: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      await requireConference(tx, m.chapterId, data.eventId);
      const rows = await tx<{ site_item_id: string | null; image_id: string | null; title: string }>`
        select site_item_id, image_id, title from event_sessions
        where id = ${data.sessionId} and event_id = ${data.eventId}
      `;
      const row = rows[0];
      if (!row) return { ok: true };
      const removed = await tx<{ title: string }>`
        delete from event_sessions where id = ${data.sessionId} and event_id = ${data.eventId}
        returning title
      `;
      if (!removed[0]) return { ok: true };
      if (row.site_item_id) {
        await tx`delete from site_items where id = ${row.site_item_id} and chapter_id = ${m.chapterId}`;
      }
      if (row.image_id) await releaseUnusedImage(tx, m.chapterId, row.image_id);
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "conference_session_removed",
        entity: "event",
        entityId: data.eventId,
        detail: { what: "session", name: removed[0].title },
      });
      return { ok: true };
    });
  });
