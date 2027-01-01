/**
 * The attendee app: one event on a phone. The schedule is the published program.
 * My ticket and the people list need an attendee's private link.
 */

import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { consentDetailsPurgeOpen, eventLastDay } from "@/lib/payments/consent-rules";
import { paymentStateLabel } from "@/lib/payments/payment-link-rules";
import { holdLapsed } from "@/lib/payments/registration-rules";
import {
  ABOUT_MAX,
  APP_LINKS_KEPT,
  ASK_MAX,
  appAccess,
  appDays,
  cleanProfile,
  mapHref,
  mapUrlProblem,
  ticketUrl,
  type AppAccess,
  type AppPerson,
  type AppProfile,
} from "./attendee-app-rules";
import { recordAudit } from "./audit";
import { lineupFromSpeakers, type ConferenceItem } from "./conference-page";
import { CHAPTER_TIME_ZONE, todayIn } from "./dates";
import { nid } from "./ids";
import { assertAdmin, assertEditor, loadMember } from "./member";
import { hashInviteToken, newInviteToken } from "./operator-rules";
import { publicOrigin } from "./page-head";
import { readPublicPage } from "./site";
import { qrPath } from "./ticket-qr";

type Sql = Awaited<ReturnType<typeof getSql>>;

const tokenField = z.string().trim().min(16).max(200);

const NO_LINK = "This link does not open an app. Ask the chapter for a new one.";

async function firstChapterId(sql: Sql): Promise<string | null> {
  const rows = await sql<{ id: string }>`select id from chapters order by created_at limit 1`;
  return rows[0]?.id ?? null;
}

async function requireEvent(sql: Sql, chapterId: string, eventId: string) {
  const rows = await sql<{ id: string; title: string; slug: string | null; published: boolean | null }>`
    select e.id, e.title, i.slug, i.published
    from events e
    left join site_items i on i.id = e.public_item_id and i.chapter_id = e.chapter_id
    where e.id = ${eventId} and e.chapter_id = ${chapterId}
  `;
  if (!rows[0]) throw new Error("Event not found");
  return rows[0];
}

/** True once the after-event purge may run. New links after it would outlive it. */
async function appTimeOver(sql: Sql, chapterId: string, eventId: string): Promise<boolean> {
  const rows = await sql<{ starts_at: Date | string | null; ends_at: Date | string | null; timezone: string }>`
    select starts_at, ends_at, timezone from events where id = ${eventId} and chapter_id = ${chapterId}
  `;
  const event = rows[0];
  if (!event) return false;
  const lastDay = eventLastDay(event.starts_at, event.ends_at, event.timezone);
  return lastDay !== null && consentDetailsPurgeOpen(lastDay, todayIn(event.timezone));
}

type AppSettings = {
  event_id: string;
  slug: string | null;
  directions: string | null;
  parking: string | null;
  map_url: string | null;
};

/** Everything a phone shows that is already on the public page, plus the directions. */
async function readGuide(sql: Sql, chapterId: string, settings: AppSettings) {
  let page = settings.slug ? await readPublicPage(sql, chapterId, settings.slug, false) : null;
  if (page?.canonicalSlug) page = await readPublicPage(sql, chapterId, page.canonicalSlug, false);
  if (!page) return null;
  const items: ConferenceItem[] = page.program;
  const roomRows = await sql<{ site_item_id: string; room: string }>`
    select s.site_item_id, s.room
    from event_sessions s
    join events e on e.id = s.event_id and e.chapter_id = ${chapterId}
    where s.event_id = ${settings.event_id} and s.site_item_id is not null and s.room is not null
  `;
  const rooms = Object.fromEntries(roomRows.map((row) => [row.site_item_id, row.room]));
  return {
    eventId: settings.event_id,
    title: page.title,
    whenLabel: page.when_label,
    location: page.location,
    contactEmail: page.contact_email,
    days: appDays(items, page.sessionFacts, rooms, page.programTimeZone || CHAPTER_TIME_ZONE),
    speakers: lineupFromSpeakers(page.speakerLineup, items).map((speaker) => ({
      slug: speaker.slug,
      name: speaker.title,
      line: speaker.line,
      bio: speaker.bio,
      headshot: speaker.headshot,
    })),
    notices: items
      .filter((item) => item.kind === "announcement")
      .map((item) => ({ id: item.id, title: item.title, summary: item.summary })),
    directions: settings.directions,
    parking: settings.parking,
    mapHref: mapHref(settings.map_url, page.location),
  };
}

export type AppGuide = NonNullable<Awaited<ReturnType<typeof readGuide>>>;

/** The app without a private link: schedule, speakers and directions. */
export const getPublicApp = createServerFn({ method: "GET" })
  .validator((slug: unknown) => (typeof slug === "string" ? slug.trim().slice(0, 200) : ""))
  .handler(async ({ data: slug }) => {
    if (!slug) return null;
    const sql = await getSql();
    const chapterId = await firstChapterId(sql);
    if (!chapterId) return null;
    const rows = await sql<AppSettings>`
      select ap.event_id, i.slug, ap.directions, ap.parking, ap.map_url
      from attendee_apps ap
      join events e on e.id = ap.event_id and e.chapter_id = ap.chapter_id
      join site_items i on i.id = e.public_item_id and i.chapter_id = ap.chapter_id
      where ap.chapter_id = ${chapterId} and ap.enabled and i.slug = ${slug} and i.published
      limit 1
    `;
    return rows[0] ? readGuide(sql, chapterId, rows[0]) : null;
  });

type Holder = AppSettings & {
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
    Omit<Holder, "access"> & { cancelled: boolean; created_at: string; hold_hours: number | string | null }
  >`
    select a.id as attendee_id, a.given_name, a.family_name, a.email, a.is_minor,
           a.cancelled_at is not null as cancelled,
           r.code, r.status, rp.hold_hours,
           to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
           ap.event_id, i.slug, ap.directions, ap.parking, ap.map_url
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

async function openLink(token: string) {
  const sql = await getSql();
  const chapterId = await firstChapterId(sql);
  const holder = chapterId ? await holderOf(sql, chapterId, token) : null;
  return chapterId && holder ? { sql, chapterId, holder } : null;
}

function originNow(): string {
  return (
    publicOrigin({ PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN, BETTER_AUTH_URL: process.env.BETTER_AUTH_URL }) ||
    new URL(getRequest().url).origin
  );
}

export const getAttendeeApp = createServerFn({ method: "GET" })
  .validator((token: unknown) => (typeof token === "string" ? token.trim().slice(0, 200) : ""))
  .handler(async ({ data: token }) => {
    if (!token) return null;
    const opened = await openLink(token);
    if (!opened) return null;
    const { sql, chapterId, holder } = opened;
    const guide = await readGuide(sql, chapterId, holder);
    if (!guide) return null;
    const tickets = await sql<{ name: string }>`
      select t.name
      from attendee_items ai
      join ticket_types t on t.id = ai.ticket_type_id and t.chapter_id = ${chapterId}
      where ai.attendee_id = ${holder.attendee_id}
      order by t.sort_order, t.name
    `;
    const profiles = await sql<{ listed: boolean; about: string | null; ask_about: string | null; show_email: boolean }>`
      select listed, about, ask_about, show_email
      from attendee_profiles
      where attendee_id = ${holder.attendee_id} and chapter_id = ${chapterId}
    `;
    const saved = profiles[0];
    const profile: AppProfile = {
      listed: saved?.listed ?? false,
      about: saved?.about ?? "",
      askAbout: saved?.ask_about ?? "",
      showEmail: saved?.show_email ?? false,
    };
    return {
      guide,
      me: {
        name: `${holder.given_name} ${holder.family_name}`.trim(),
        email: holder.email,
        code: holder.code,
        status: paymentStateLabel(holder.status),
        tickets: tickets.map((ticket) => ticket.name),
        access: holder.access,
        qr:
          holder.access.ticket === "valid"
            ? qrPath(ticketUrl(originNow(), holder.event_id, holder.attendee_id))
            : null,
        profile,
      },
    };
  });

export type AppMe = NonNullable<Awaited<ReturnType<typeof getAttendeeApp>>>["me"];

/** People who chose to be listed, for another attendee of the same event. */
export const listAppPeople = createServerFn({ method: "POST" })
  .validator(z.object({ token: tokenField }).parse)
  .handler(async ({ data }): Promise<AppPerson[]> => {
    const opened = await openLink(data.token);
    if (!opened) throw new Error(NO_LINK);
    const { sql, chapterId, holder } = opened;
    if (!holder.access.people) throw new Error("The people list opens when your registration is complete.");
    const rows = await sql<{
      id: string;
      given_name: string;
      family_name: string;
      about: string | null;
      ask_about: string | null;
      email: string | null;
    }>`
      select a.id, a.given_name, a.family_name, p.about, p.ask_about,
             case when p.show_email then a.email end as email
      from attendee_profiles p
      join registration_attendees a on a.id = p.attendee_id and a.chapter_id = p.chapter_id
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      where p.chapter_id = ${chapterId} and p.event_id = ${holder.event_id} and r.event_id = p.event_id
        and p.listed and a.cancelled_at is null and not a.is_minor and r.status in ('paid', 'free')
      order by a.family_name, a.given_name, a.id
    `;
    return rows.map((row) => ({
      // The list does not hand out attendee ids: a check-in code is made from one.
      id: hashInviteToken(row.id).slice(0, 16),
      name: `${row.given_name} ${row.family_name}`.trim(),
      about: row.about ?? "",
      askAbout: row.ask_about ?? "",
      email: row.email,
      me: row.id === holder.attendee_id,
    }));
  });

export const saveAppProfile = createServerFn({ method: "POST" })
  .validator(
    z.object({
      token: tokenField,
      listed: z.boolean(),
      about: z.string().max(ABOUT_MAX * 2),
      askAbout: z.string().max(ASK_MAX * 2),
      showEmail: z.boolean(),
    }).parse,
  )
  .handler(async ({ data }): Promise<AppProfile> => {
    const opened = await openLink(data.token);
    if (!opened) throw new Error(NO_LINK);
    const { sql, chapterId, holder } = opened;
    if (!holder.access.people) throw new Error("The people list opens when your registration is complete.");
    const profile = cleanProfile(data, Boolean(holder.email?.trim()));
    await sql`
      insert into attendee_profiles (attendee_id, chapter_id, event_id, listed, about, ask_about, show_email, updated_at)
      values (
        ${holder.attendee_id}, ${chapterId}, ${holder.event_id}, ${profile.listed},
        ${profile.about || null}, ${profile.askAbout || null}, ${profile.showEmail}, now()
      )
      on conflict (attendee_id) do update set
        listed = excluded.listed,
        about = excluded.about,
        ask_about = excluded.ask_about,
        show_email = excluded.show_email,
        updated_at = now()
    `;
    return profile;
  });

/** A new link. `replace` ends the attendee's other links; otherwise only the oldest past the limit end. */
async function issueAppLink(tx: Sql, chapterId: string, attendeeId: string, replace: boolean): Promise<string> {
  const token = newInviteToken();
  const keep = replace ? 0 : APP_LINKS_KEPT - 1;
  await tx`select id from registration_attendees where id = ${attendeeId} and chapter_id = ${chapterId} for update`;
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

/** From the registration page. The registration's own link is the proof; no operator sign-in. */
export const makeAppLink = createServerFn({ method: "POST" })
  .validator(z.object({ token: z.string().min(1).max(200), attendeeId: z.string().min(1).max(64) }).parse)
  .handler(async ({ data }) =>
    withTransaction(async (tx) => {
      const chapterId = await firstChapterId(tx);
      const rows = await tx<{ id: string }>`
        select a.id
        from registration_attendees a
        join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
        join attendee_apps ap on ap.event_id = r.event_id and ap.chapter_id = r.chapter_id and ap.enabled
        where a.id = ${data.attendeeId} and a.chapter_id = ${chapterId} and a.cancelled_at is null
          and r.status in ('pending', 'paid', 'free')
          and r.manage_token_hash = ${hashInviteToken(data.token.trim())}
        for share of ap
      `;
      if (!chapterId || !rows[0]) throw new Error("We couldn't find that registration.");
      return { path: await issueAppLink(tx, chapterId, data.attendeeId, false) };
    }),
  );

export const getAppDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((eventId: string) => eventId)
  .handler(async ({ context, data: eventId }) => {
    const m = await loadMember(context.userId);
    const sql = await getSql();
    const event = await requireEvent(sql, m.chapterId, eventId);
    const rows = await sql<{
      enabled: boolean;
      directions: string | null;
      parking: string | null;
      map_url: string | null;
    }>`
      select enabled, directions, parking, map_url from attendee_apps
      where event_id = ${eventId} and chapter_id = ${m.chapterId}
    `;
    const counts = await sql<{ opened: number; listed: number }>`
      select
        (select count(distinct l.attendee_id)::int
           from attendee_app_links l
           join registration_attendees a on a.id = l.attendee_id and a.chapter_id = l.chapter_id
           join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
           where l.chapter_id = ${m.chapterId} and r.event_id = ${eventId}) as opened,
        (select count(*)::int from attendee_profiles p
           where p.chapter_id = ${m.chapterId} and p.event_id = ${eventId} and p.listed) as listed
    `;
    return {
      role: m.role,
      title: event.title,
      publicPath: event.slug && event.published ? `/p/${event.slug}/app` : null,
      enabled: rows[0]?.enabled ?? false,
      directions: rows[0]?.directions ?? "",
      parking: rows[0]?.parking ?? "",
      mapUrl: rows[0]?.map_url ?? "",
      withLink: counts[0]?.opened ?? 0,
      listed: counts[0]?.listed ?? 0,
    };
  });

export const saveAppDirections = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      directions: z.string().max(4000),
      parking: z.string().max(4000),
      mapUrl: z.string().max(1000),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    const problem = mapUrlProblem(data.mapUrl);
    if (problem) throw new Error(problem);
    return withTransaction(async (tx) => {
      await requireEvent(tx, m.chapterId, data.eventId);
      await tx`
        insert into attendee_apps (event_id, chapter_id, directions, parking, map_url, updated_at, updated_by)
        values (
          ${data.eventId}, ${m.chapterId}, ${data.directions.trim() || null}, ${data.parking.trim() || null},
          ${data.mapUrl.trim() || null}, now(), ${m.userId}
        )
        on conflict (event_id) do update set
          directions = excluded.directions,
          parking = excluded.parking,
          map_url = excluded.map_url,
          updated_at = now(),
          updated_by = excluded.updated_by
      `;
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "attendee_app_saved",
        entity: "event",
        entityId: data.eventId,
        detail: { what: "directions" },
      });
      return { ok: true };
    });
  });

export const setAttendeeApp = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), enabled: z.boolean() }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertAdmin(m.role);
    return withTransaction(async (tx) => {
      const event = await requireEvent(tx, m.chapterId, data.eventId);
      if (data.enabled && !(event.slug && event.published)) {
        throw new Error("Publish this event's web page first. The app reads its schedule from there.");
      }
      if (data.enabled && (await appTimeOver(tx, m.chapterId, data.eventId))) {
        throw new Error("This event ended more than 30 days ago, so its app stays off.");
      }
      await tx`
        insert into attendee_apps (event_id, chapter_id, enabled, updated_at, updated_by)
        values (${data.eventId}, ${m.chapterId}, ${data.enabled}, now(), ${m.userId})
        on conflict (event_id) do update set
          enabled = excluded.enabled,
          updated_at = now(),
          updated_by = excluded.updated_by
      `;
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: data.enabled ? "attendee_app_on" : "attendee_app_off",
        entity: "event",
        entityId: data.eventId,
        detail: {},
      });
      return { ok: true };
    });
  });

/** From the registrations desk, for someone who lost their link. Their earlier links stop working. */
export const replaceAppLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), attendeeId: z.string().min(1).max(64) }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const rows = await tx<{ id: string }>`
        select a.id
        from registration_attendees a
        join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
        where a.id = ${data.attendeeId} and a.chapter_id = ${m.chapterId} and r.event_id = ${data.eventId}
          and a.cancelled_at is null
      `;
      if (!rows[0]) throw new Error("Attendee not found.");
      const apps = await tx<{ enabled: boolean }>`
        select enabled from attendee_apps
        where event_id = ${data.eventId} and chapter_id = ${m.chapterId}
        for share
      `;
      if (!apps[0]?.enabled) throw new Error("Turn on the attendee app for this event first.");
      const path = await issueAppLink(tx, m.chapterId, data.attendeeId, true);
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "attendee_app_link",
        entity: "registration_attendee",
        entityId: data.attendeeId,
        detail: { eventId: data.eventId },
      });
      return { path };
    });
  });
